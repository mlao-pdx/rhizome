import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { Lexer } from 'chevrotain';
import prettier from 'prettier';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RAILROAD_DIR = path.join(ROOT_DIR, 'docs', 'railroad');
const ASSETS_DIR = path.join(RAILROAD_DIR, 'assets');
const README_PATH = path.join(RAILROAD_DIR, 'README.md');

const SVG_STYLE = `<style>
  :root {
    --rr-bg: #f8fafc;
    --rr-card-border: #e2e8f0;
    --rr-track: #334155;
    --rr-term-fill: #e0f2fe;
    --rr-term-stroke: #0284c7;
    --rr-term-text: #0c4a6e;
    --rr-nonterm-fill: #ede9fe;
    --rr-nonterm-stroke: #7c3aed;
    --rr-nonterm-text: #2e1065;
    --rr-comment-text: #475569;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --rr-bg: #0f172a;
      --rr-card-border: #334155;
      --rr-track: #cbd5e1;
      --rr-term-fill: #0c4a6e;
      --rr-term-stroke: #38bdf8;
      --rr-term-text: #f0f9ff;
      --rr-nonterm-fill: #2e1065;
      --rr-nonterm-stroke: #a78bfa;
      --rr-nonterm-text: #f5f3ff;
      --rr-comment-text: #94a3b8;
    }
  }
  svg.railroad-diagram {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  }
  rect.railroad-card {
    fill: var(--rr-bg);
    stroke: var(--rr-card-border);
    stroke-width: 1.5;
  }
  svg.railroad-diagram path {
    stroke-width: 2;
    stroke: var(--rr-track);
    fill: none;
  }
  svg.railroad-diagram text {
    font: 600 13px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    text-anchor: middle;
  }
  svg.railroad-diagram g.terminal rect {
    fill: var(--rr-term-fill);
    stroke: var(--rr-term-stroke);
    stroke-width: 1.5;
  }
  svg.railroad-diagram g.terminal text {
    fill: var(--rr-term-text);
  }
  svg.railroad-diagram g.non-terminal rect {
    fill: var(--rr-nonterm-fill);
    stroke: var(--rr-nonterm-stroke);
    stroke-width: 1.5;
  }
  svg.railroad-diagram g.non-terminal text {
    fill: var(--rr-nonterm-text);
  }
  svg.railroad-diagram text.comment {
    font: italic 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    fill: var(--rr-comment-text);
  }
</style>`;

function escapeXmlAttr(value) {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function escapeXmlText(value) {
	return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function loadChevrotainDiagramsBuilder() {
	const diagramsDir = path.join(ROOT_DIR, 'node_modules', 'chevrotain', 'diagrams');
	const railroadCode = fs.readFileSync(
		path.join(diagramsDir, 'vendor', 'railroad-diagrams.js'),
		'utf8',
	);
	const builderCode = fs.readFileSync(
		path.join(diagramsDir, 'src', 'diagrams_builder.js'),
		'utf8',
	);

	const railroadExports = {};
	const railroadModule = { exports: railroadExports };
	vm.runInNewContext(railroadCode, {
		exports: railroadExports,
		module: railroadModule,
	});

	const FakeSVGPrototype = Object.getPrototypeOf(railroadModule.exports.Diagram.prototype);
	FakeSVGPrototype.escapeString = escapeXmlText;
	FakeSVGPrototype.toString = function toString() {
		let str = `<${this.tagName}`;
		const isGroup = this.tagName === 'g' || this.tagName === 'svg';
		if (this.tagName === 'svg') {
			str += ' xmlns="http://www.w3.org/2000/svg" role="img"';
		}
		for (const attr of Object.keys(this.attrs)) {
			const val = this.attrs[attr];
			if (val === undefined || val === null) {
				continue;
			}
			str += ` ${attr}="${escapeXmlAttr(val)}"`;
		}
		str += '>';
		if (isGroup) {
			str += '\n';
		}
		if (this.tagName === 'svg') {
			const width = Number(this.attrs.width) || 0;
			const height = Number(this.attrs.height) || 0;
			const cardW = Math.max(0, width - 2);
			const cardH = Math.max(0, height - 2);
			str += `${SVG_STYLE}\n<rect class="railroad-card" x="1" y="1" width="${cardW}" height="${cardH}" rx="8" ry="8"></rect>\n`;
		}
		if (typeof this.children === 'string') {
			str += escapeXmlText(this.children);
		} else {
			for (const child of this.children) {
				str += child;
			}
		}
		str += `</${this.tagName}>\n`;
		return str;
	};

	const builderExports = {};
	const builderModule = { exports: builderExports };
	vm.runInNewContext(builderCode, {
		exports: builderExports,
		module: builderModule,
		require(id) {
			if (id === '../vendor/railroad-diagrams') {
				return railroadModule.exports;
			}
			throw new Error(`Unexpected require("${id}") in diagrams_builder.js`);
		},
	});

	return builderModule.exports;
}

function writeFileIfChanged(filePath, content) {
	if (fs.existsSync(filePath)) {
		const current = fs.readFileSync(filePath, 'utf8');
		if (current === content) {
			return false;
		}
	}
	fs.writeFileSync(filePath, content, 'utf8');
	return true;
}

const RULE_METADATA = {
	query: {
		ebnf: 'Query ::= OrExpression? EOF',
		description:
			'Entry rule for Liquid-harmonized filter queries. An empty or whitespace-only query lowers to `MATCH_ALL`.',
	},
	orExpression: {
		ebnf: 'OrExpression ::= AndExpression ( "or" AndExpression )*',
		description:
			'Document-level 4-valued disjunction (`or`, where `TRUE` dominates and `INVALID` beats `VACUOUS`). Lower precedence than `and` and unary `not`.',
	},
	andExpression: {
		ebnf: 'AndExpression ::= NotExpression ( "and"? NotExpression )*',
		description:
			'Document-level 4-valued conjunction (`and`, where `FALSE` dominates and `INVALID` beats `VACUOUS`). Adjacent expressions without an explicit `and` keyword are implicitly conjoined.',
	},
	notExpression: {
		ebnf: 'NotExpression ::= "not" NotExpression | Primary',
		description:
			'Unary 4-valued negation (`not`, swapping `TRUE` ↔ `FALSE` while preserving `VACUOUS` and `INVALID`) or a `Primary` filter atom. Increments syntactic nesting depth by `+1`.',
	},
	primary: {
		ebnf: 'Primary ::= TagShorthand | SearchClause | ClauseExpression',
		description:
			'Disambiguated atomic filter unit: `#tag` shorthand, positional `search(...)` prose clause, or a 6-level expression/subject/collection/graph clause.',
	},
	parenthesized: {
		ebnf: 'Parenthesized ::= "(" OrExpression ")"',
		description:
			'Groups a boolean filter or scalar arithmetic subexpression inside `(...)`. Increments syntactic nesting depth by `+1`.',
	},
	tagShorthand: {
		ebnf: 'TagShorthand ::= TagLiteral',
		description:
			'Closed-World `#tag` shorthand (e.g. `#work/urgent`) matching exact or prefix-hierarchical nested tags case-insensitively.',
	},
	searchClause: {
		ebnf: 'SearchClause ::= "search" "(" ( SearchArg ( "," SearchArg )* )? ")"',
		description:
			'Positional block-aligned prose search requiring all quoted phrases and inline `#tag` items in a single `search(...)` call to co-occur within the same logical prose block.',
	},
	searchArg: {
		ebnf: 'SearchArg ::= Identifier ( ":" ( BooleanLiteral | "-"? NumberLiteral | QuotedString | Identifier | "null" ) )? | QuotedString | TagLiteral',
		description:
			'Single argument inside `search(...)`: a quoted word/phrase (supporting trailing `"stem*"` prefix wildcards), an inline `#tag`, or keyword options `near: <PositiveInt>` and `fuzzy: <true | false>`.',
	},
	clauseExpression: {
		ebnf: 'ClauseExpression ::= AdditiveExpr ( GraphArrow GraphTarget | Subquery | EpistemicTail | ComparisonTail )?',
		description:
			'Unified clause supporting graph traversal (`->`, `<-`), correlated collection `{ ... }` blocks, 2-valued epistemic `is [not] ...` tests, general LHS/RHS scalar comparisons, parenthesized boolean groups, or bare `Subject` truthiness.',
	},
	subject: {
		ebnf: 'Subject ::= DotSelector | DottedPath | Identifier',
		description:
			'Property selector (`.prop`, `."Space Key"`, `.(Classifier)`), dotted path (`file.name`, `tasks.status`, `properties.prop`, `properties.(Classifier)`), or collection/sub-field identifier.',
	},
	epistemicTail: {
		ebnf: 'EpistemicTail ::= "is" "not"? ( "null" | Identifier )',
		description:
			'Crisp 2-valued epistemic state test (`is [not] null | present | missing | valid | invalid`), always evaluating to `TRUE` or `FALSE`.',
	},
	comparisonTail: {
		ebnf: 'ComparisonTail ::= ( CompOp | "in" | "contains" | "overlaps" | "matches" ) AdditiveExpr',
		description:
			'Non-chaining infix comparison supporting strict and side-placed nullable `?` operators (`==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `contains`, `overlaps`, `matches /pattern/imsu`, plus 28 `[?]<op>[?]` nullable forms excluding `matches?` / `?matches?`).',
	},
	additiveExpr: {
		ebnf: 'AdditiveExpr ::= MultiplicativeExpr ( ( "+" | "-" ) MultiplicativeExpr )*',
		description:
			'Left-associative numeric addition/subtraction and 9-unit temporal duration shifting (`Temporal ± Duration`, `Duration + Temporal`, `Temporal - Temporal`). Binary `+` and `-` both require surrounding whitespace.',
	},
	multiplicativeExpr: {
		ebnf: 'MultiplicativeExpr ::= RangeAtom ( ( "*" | "/" | "%" ) RangeAtom )*',
		description:
			'Left-associative floating-point multiplication (`*`), division (`/`), and modulo (`%`), propagating `VACUOUS` on `/ 0` and `% 0`.',
	},
	rangeAtom: {
		ebnf: 'RangeAtom ::= UnaryScalarExpr ( ".." UnaryScalarExpr )?',
		description:
			'Tight unspaced range construction (`a..b`, tighter than `* / %` and `+ -`) producing a crisp numeric `[low, high]` interval or temporal `[start, end)` interval. Shifted endpoints require parentheses (`(@today - 7d)..@today`).',
	},
	unaryScalarExpr: {
		ebnf: 'UnaryScalarExpr ::= ( "-" | "+" ) UnaryScalarExpr | ScalarAtom',
		description:
			'Unary numeric/duration sign prefix (`-`, `+`) or an atomic `ScalarAtom` operand.',
	},
	arrayLiteral: {
		ebnf: 'ArrayLiteral ::= "[" ( AdditiveExpr ( "," AdditiveExpr )* ","? )? "]"',
		description:
			'Bracketed 1D set literal (`["lead", "qa"]`, `[1, 2, 3]`, `[[[Ada]], [[Grace]]]`) with optional trailing comma. Increments syntactic nesting depth by `+1`; nested `[...]` literals are rejected.',
	},
	scalarAtom: {
		ebnf: 'ScalarAtom ::= Parenthesized | ArrayLiteral | Subject | "null" | BooleanLiteral | UncertainLiteral | DurationLiteral | PercentLiteral | NumberLiteral | DateTimeLiteral | QuotedString | RegexLiteral | WikiLinkValue | ThisReference | QueryReference',
		description:
			'Atomic scalar, `~...~` uncertain range/event, `[...]` set literal, or parenthesized expression: `(...)`, `[...]`, `Subject`, `null`, boolean, `~...~`, 9-unit `DurationLiteral`, postfix `<number>%` proportion, number, ISO/relative temporal literal (`YYYY-Q[1-4]`, `YYYY-W01..W53`), string, contextual `/regex/imsu`, `[[wikilink]]`, `this.<path>`, or `query.<name>.<path>`.',
	},
	graphTarget: {
		ebnf: 'GraphTarget ::= Subquery | QueryReference | ThisReference',
		description:
			'Target node set for a graph traversal arrow: an inline `{ ... }` subquery, a sibling `query.<name>` result set, or the hosting note `this`.',
	},
	subquery: {
		ebnf: 'Subquery ::= "{" OrExpression? "}"',
		description:
			'Brace-delimited inner query used either as a correlated existential collection block (`tasks { status == "open" }`) or as a graph traversal target (`links -> { #goal }`). Increments syntactic nesting depth by `+1`.',
	},
};

const SECTIONS = [
	{
		title: '1. Top-Level Query & Boolean Expressions',
		intro: 'These productions define top-level query entry, operator precedence (`or` < `and` < `not`), implicit whitespace conjunction, parenthesized grouping, and `#tag` shorthands.',
		rules: [
			'query',
			'orExpression',
			'andExpression',
			'notExpression',
			'primary',
			'parenthesized',
			'tagShorthand',
		],
	},
	{
		title: '2. Positional Prose & Co-Located Tag Search (`search(...)`)',
		intro: '`search(...)` matches phrases, `"stem*"` prefixes, length-scaled `fuzzy: true` OSA Damerau-Levenshtein whole words, `near: N` proximity windows, and inline `#tag` spans within the same logical prose block.',
		rules: ['searchClause', 'searchArg'],
	},
	{
		title: '3. 6-Level Scalar/Temporal Expressions, Comparisons & Epistemic Checks',
		intro: 'Subjects, literals, `this.*`, and `query.<name>.*` compose through left-associative `* / %` and `+ -` arithmetic/duration-shift expressions into non-chaining 4VL comparisons or 2-valued `is [not] ...` epistemic tests.',
		rules: [
			'clauseExpression',
			'subject',
			'epistemicTail',
			'comparisonTail',
			'additiveExpr',
			'multiplicativeExpr',
			'rangeAtom',
			'unaryScalarExpr',
			'arrayLiteral',
			'scalarAtom',
		],
	},
	{
		title: '4. Correlated Collection Blocks & Graph Traversal',
		intro: 'Brace `{ ... }` blocks act as correlated existential item filters on object collections (`tasks`, `headings`, `links`, `embeds`, `blocks`, `backlinks`) and as target subqueries after graph arrows (`->`, `<-`, `*`, `..N`, `M..N`).',
		rules: ['graphTarget', 'subquery'],
	},
];

/**
 * Formats `text` as a single-line Markdown inline code span safe for a GFM pipe-table cell.
 * Uses a wider backtick fence when `text` contains backticks, normalizes line breaks, and ensures
 * every `|` is preceded by an odd number of backslashes so GFM never splits the cell, without
 * double-escaping general regex backslashes inside the code span.
 */
export function formatTableCodeSpan(text) {
	const singleLine = String(text).replace(/\r\n|\r|\n/g, ' ');
	const pipeSafe = singleLine.replace(/(\\*)\|/g, (_, slashes) =>
		slashes.length % 2 === 0 ? `${slashes}\\|` : `${slashes}|`,
	);
	let maxBackticks = 0;
	for (const run of pipeSafe.match(/`+/g) ?? []) {
		if (run.length > maxBackticks) {
			maxBackticks = run.length;
		}
	}
	const fence = '`'.repeat(maxBackticks + 1);
	const pad =
		pipeSafe.length === 0 ||
		pipeSafe.startsWith('`') ||
		pipeSafe.endsWith('`') ||
		pipeSafe.startsWith(' ') ||
		pipeSafe.endsWith(' ')
			? ' '
			: '';
	return `${fence}${pad}${pipeSafe}${pad}${fence}`;
}

export function formatTokenPatternCell(pattern) {
	if (pattern instanceof RegExp) {
		return formatTableCodeSpan(`/${pattern.source}/`);
	}
	if (typeof pattern === 'function') {
		return '*(custom matcher)*';
	}
	return formatTableCodeSpan(String(pattern ?? ''));
}

export async function generateRailroadDocs() {
	const jiti = createJiti(import.meta.url, {
		moduleCache: false,
		alias: {
			'@core': path.join(ROOT_DIR, 'src', 'core'),
			'@ports': path.join(ROOT_DIR, 'src', 'ports'),
			'@adapters': path.join(ROOT_DIR, 'src', 'adapters'),
			'@ui': path.join(ROOT_DIR, 'src', 'ui'),
		},
	});
	const { SearchParser, ALL_TOKENS, MAX_QUERY_LENGTH, MAX_SYNTACTIC_DEPTH } = await jiti.import(
		path.join(ROOT_DIR, 'src', 'core', 'search', 'index.ts'),
	);

	const parser = new SearchParser();
	const productions = parser.getSerializedGastProductions();
	const builder = loadChevrotainDiagramsBuilder();

	fs.mkdirSync(ASSETS_DIR, { recursive: true });

	const expectedSvgFiles = new Set();
	const rulesByName = new Map();

	for (const rule of productions) {
		if (rule.type !== 'Rule') {
			continue;
		}
		rulesByName.set(rule.name, rule);
		const diagram = builder.convertProductionToDiagram(rule, rule.name);
		diagram.format();
		diagram.attrs['aria-label'] = `${rule.name} railroad diagram`;

		const svgContent = diagram.toString();
		const svgFileName = `${rule.name}.svg`;
		expectedSvgFiles.add(svgFileName);
		writeFileIfChanged(path.join(ASSETS_DIR, svgFileName), svgContent);
	}

	// Remove any orphaned .svg files in docs/railroad/assets/
	for (const entry of fs.readdirSync(ASSETS_DIR)) {
		if (entry.endsWith('.svg') && !expectedSvgFiles.has(entry)) {
			fs.unlinkSync(path.join(ASSETS_DIR, entry));
		}
	}

	const documentedRules = new Set(SECTIONS.flatMap((section) => section.rules));
	for (const ruleName of rulesByName.keys()) {
		if (!documentedRules.has(ruleName)) {
			throw new Error(
				`Grammar rule "${ruleName}" in SearchParser is missing from SECTIONS in scripts/generate-railroad.mjs.`,
			);
		}
	}

	const isSkippedToken = (tok) =>
		tok.GROUP === Lexer.SKIPPED || tok.GROUP === 'whitespace' || tok.name === 'WhiteSpace';
	const nonSkippedTokenCount = ALL_TOKENS.filter((tok) => !isSkippedToken(tok)).length;

	const lines = [
		'# Filter Syntax Railroad Diagrams',
		'',
		'> **Auto-generated from [`src/core/search/parser.ts`](../../src/core/search/parser.ts) and [`src/core/search/tokens.ts`](../../src/core/search/tokens.ts).**',
		'> Normative semantics, type coercion, and diagnostic rules are specified in [`docs/spec/Filter Syntax.md`](../spec/Filter%20Syntax.md).',
		'',
		'## Overview',
		'',
		`Rhizome parses filter queries with a single-pass Chevrotain lexer and a disambiguated LL(k) \`CstParser\` (\`SearchParser\`) comprising **${rulesByName.size} grammar productions** and **${nonSkippedTokenCount} lexical tokens** (plus skipped whitespace).`,
		'',
		'### Visual Legend',
		'',
		"- **Rounded pills** (blue) represent **lexical terminals** consumed directly from the token stream (labelled with their human-readable token `label`, e.g. `'['`, `'OR'`, `'quoted string'`, `'comparison operator'`).",
		'- **Rectangular boxes** (purple) represent **non-terminal subrules** referencing another production in this document.',
		'- **Syntactic Resource Limits**: Maximum query length is **`' +
			MAX_QUERY_LENGTH +
			'` UTF-16 code units**; maximum syntactic nesting depth across unary negation (`NOT` / `!`) and parenthesized groups (`(...)`) is **`' +
			MAX_SYNTACTIC_DEPTH +
			'` levels**.',
		'',
	];

	for (const section of SECTIONS) {
		lines.push(`## ${section.title}`, '', section.intro, '');
		for (const ruleName of section.rules) {
			const rule = rulesByName.get(ruleName);
			if (!rule) {
				throw new Error(`Missing grammar rule "${ruleName}" in SearchParser.`);
			}
			const meta = RULE_METADATA[ruleName];
			if (!meta) {
				throw new Error(`Missing metadata for grammar rule "${ruleName}".`);
			}
			lines.push(
				`### \`${ruleName}\``,
				'',
				meta.description,
				'',
				'```ebnf',
				meta.ebnf,
				'```',
				'',
				`![${ruleName}](./assets/${ruleName}.svg)`,
				'',
			);
		}
	}

	lines.push(
		'## 5. Lexical Tokens Reference',
		'',
		'Tokens are evaluated by `SearchLexer` in priority order (`ALL_TOKENS`). Every non-skipped token defines a concise `label` used in both the railroad diagrams above and runtime `SYNTAX_ERROR` messages.',
		'',
		'| Priority | Token Name | Diagram & Diagnostic `label` | Pattern |',
		'| --- | --- | --- | --- |',
	);

	ALL_TOKENS.forEach((tok, idx) => {
		const priority = idx + 1;
		const name = formatTableCodeSpan(tok.name);
		const isSkipped = isSkippedToken(tok);
		const label = isSkipped ? '*(skipped)*' : formatTableCodeSpan(`'${tok.LABEL}'`);
		const patternCell = formatTokenPatternCell(tok.PATTERN);
		lines.push(`| ${priority} | ${name} | ${label} | ${patternCell} |`);
	});

	lines.push('');

	const rawMarkdown = lines.join('\n');
	const prettierConfig = (await prettier.resolveConfig(README_PATH)) ?? {};
	const formattedMarkdown = await prettier.format(rawMarkdown, {
		...prettierConfig,
		filepath: README_PATH,
	});

	writeFileIfChanged(README_PATH, formattedMarkdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
	await generateRailroadDocs();
}
