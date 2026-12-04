import type { ClassifiedEntry, ClassifierErrorReason } from './classifier';

/** Half-open UTF-16 code-unit offset interval `[from, to)`. */
export interface TextRange {
	readonly from: number;
	readonly to: number;
}

/** Single line descriptor emitted during line-splitting over UTF-16 offsets. */
export interface ScannedLine {
	/** Zero-based line index within the document. */
	readonly lineIndex: number;
	/** One-based line number within the document. */
	readonly lineNumber: number;
	/** Inclusive UTF-16 start offset of the line content. */
	readonly from: number;
	/** Exclusive UTF-16 end offset of the line content (before any `\n`, `\r\n`, or `\r`). */
	readonly to: number;
	/** Exclusive UTF-16 offset after the trailing line break (`=== to` on the final line). */
	readonly lineBreakEnd: number;
}

/** Block-comment framing mode determined by the §3.3 line prefix before `%%`. */
export type BlockCommentKind = 'plain' | 'container';

/** Reason a multi-line {@link BlockCommentObservation} terminated. */
export type BlockCommentTerminator = 'closed' | 'blank-line' | 'eof';

/** Category of range excluded from property and marker recognition by the Unified Scanner (§3). */
export type ExcludedRangeKind =
	'frontmatter' | 'fenced-code' | 'indented-code' | 'inline-code' | 'block-comment';

/**
 * UTF-16 range excluded by the Unified Scanner (§3.4–§3.5).
 *
 * @remarks
 * Carries optional fence metadata (`fenceChar`, `fenceLength`, `infoString`) and
 * block-comment framing (`blockCommentKind`) so downstream consumers (`| body` in
 * Stage 2 and CM6 Live Preview in Stage 5) never need to re-parse excluded blocks.
 */
export interface ExcludedRange {
	readonly kind: ExcludedRangeKind;
	readonly from: number;
	readonly to: number;
	readonly startLineIndex: number;
	readonly endLineIndex: number;
	readonly fenceChar?: '`' | '~' | undefined;
	readonly fenceLength?: number | undefined;
	readonly infoString?: string | undefined;
	readonly blockCommentKind?: BlockCommentKind | undefined;
}

/** Single-line `%%...%%` inline comment paired by the Unified Scanner in `Normal` state (§3.2). */
export interface ScannedInlineComment {
	/** Inclusive UTF-16 start offset of the opening `%%`. */
	readonly from: number;
	/** Exclusive UTF-16 end offset after the closing `%%`. */
	readonly to: number;
	/** Inclusive UTF-16 start offset of the comment payload (`from + 2`). */
	readonly payloadFrom: number;
	/** Exclusive UTF-16 end offset of the comment payload (`to - 2`). */
	readonly payloadTo: number;
	readonly lineIndex: number;
	readonly lineNumber: number;
	/** True when the closing `%%` is preceded by an odd backslash run inside the payload (`\%%`). */
	readonly closerEscaped: boolean;
	/** Length of the contiguous `%` run starting at the closing `%%` (`>= 2`; e.g. `3` on `50%%%`). */
	readonly closerPercentRunLength: number;
}

/** §3.6 scanner observation for an unclosed or multi-line `BlockComment` (§3.4). */
export interface BlockCommentObservation {
	readonly from: number;
	readonly to: number;
	readonly kind: BlockCommentKind;
	readonly terminator: BlockCommentTerminator;
	readonly startLineNumber: number;
	readonly endLineNumber: number;
	readonly lineCount: number;
	/** True when closed via `%%` on a pipe-table row whose opener was outside that row. */
	readonly closedInTable: boolean;
	/** True when closed via `%%` across a different blockquote/list container prefix than its opener. */
	readonly mismatchedContainer: boolean;
}

/** §3.6 scanner observation for an unpaired mid-line `%%` left as plain text (§3.2). */
export interface StrayPercentObservation {
	readonly from: number;
	readonly to: number;
	readonly lineIndex: number;
	readonly lineNumber: number;
	/** Character immediately following `%%` on the same line, or `null` at EOL. */
	readonly nextChar: string | null;
}

/** §3.6 scanner observation for a run of `>= 3` consecutive `%` characters outside code/frontmatter. */
export interface PercentRunObservation {
	readonly from: number;
	readonly to: number;
	readonly length: number;
	readonly lineIndex: number;
	readonly lineNumber: number;
}

/** Output of the single-pass Unified Scanner (§3). */
export interface UnifiedScanResult {
	readonly lines: readonly ScannedLine[];
	readonly excludedRanges: readonly ExcludedRange[];
	readonly inlineComments: readonly ScannedInlineComment[];
	readonly blockComments: readonly BlockCommentObservation[];
	readonly strays: readonly StrayPercentObservation[];
	readonly percentRuns: readonly PercentRunObservation[];
}

/** Visibility sigil accepted on standalone-line `PositionMarkers` (§2, §4). */
export type PositionMarkerSigil = '.' | '!' | null;

/** Structural template insertion anchor (`◊prepend` or `◊append`) recognized on a standalone line (§4). */
export interface ParsedPositionMarker {
	readonly kind: 'prepend' | 'append';
	readonly sigil: PositionMarkerSigil;
	readonly label: string;
	/** Exact `[comment.from, comment.to)` span of the marker comment. */
	readonly range: TextRange;
	/** Full standalone line offsets (`[line.from, line.to)` plus `lineBreakEnd`) for template splicing. */
	readonly lineRange: {
		readonly from: number;
		readonly to: number;
		readonly lineBreakEnd: number;
	};
	readonly lineIndex: number;
	readonly lineNumber: number;
}

/** Carrier kind for a recognized Rhizome inline property (§2). */
export type RhizomePropertyCarrier = 'single' | 'pair' | 'bare';

/** Sigil for a recognized Rhizome inline property (`null` on `bare` properties). */
export type RhizomePropertySigil = '.' | '!' | '~' | null;

/** Recognized Rhizome inline property (`single`, `pair`, or `bare`) emitted by §4–§6. */
export interface ParsedRhizomeProperty {
	readonly source: 'rhizome';
	readonly carrier: RhizomePropertyCarrier;
	readonly sigil: RhizomePropertySigil;
	readonly entries: readonly ClassifiedEntry[];
	/** Untrimmed UTF-16 slice of `contentRange`. */
	readonly rawContent: string;
	/** §7 parser value (`trimSpacesAndTabs` + `"" | "null" | "Null" | "NULL" -> null`). */
	readonly value: string | null;
	/** Full span of the carrier (`[headerRange.from, trailerRange.to)`). */
	readonly range: TextRange;
	readonly headerRange: TextRange;
	readonly contentRange: TextRange;
	readonly trailerRange: TextRange;
	readonly lineIndex: number;
	readonly lineNumber: number;
}

/** Legacy Dataview wrapped inline property (`[key:: value]` or `(key:: value)`) extracted by §7 fallback. */
export interface ParsedDataviewProperty {
	readonly source: 'dataview';
	readonly key: string;
	readonly contexts: readonly string[];
	readonly rawContent: string;
	readonly value: string | null;
	readonly openDelimiter: '[' | '(';
	readonly closeDelimiter: ']' | ')';
	readonly range: TextRange;
	readonly headerRange: TextRange;
	readonly contentRange: TextRange;
	readonly trailerRange: TextRange;
	readonly lineIndex: number;
	readonly lineNumber: number;
}

/** Lossless document segment emitted by {@link InlineParseResult} satisfying invariant `P1`. */
export type InlineParseSegment =
	| { readonly kind: 'text'; readonly from: number; readonly to: number }
	| {
			readonly kind: 'property';
			readonly from: number;
			readonly to: number;
			readonly property: ParsedRhizomeProperty;
	  }
	| {
			readonly kind: 'position-marker';
			readonly from: number;
			readonly to: number;
			readonly marker: ParsedPositionMarker;
	  };

/** §9 failure reason codes for failed sigiled property and `PositionMarker` attempts. */
export type InlineParserFailureReason =
	| 'unclosed'
	| 'no-assignment'
	| 'control-character'
	| 'invalid-classifier'
	| 'text-after-header'
	| 'no-closer'
	| 'bad-closer'
	| 'invalid-position-marker'
	| 'mid-line-position-marker';

/** Structured §9 diagnostic report for a failed sigiled property or `PositionMarker` attempt. */
export interface InlineParserFailureReport {
	/** Inclusive UTF-16 offset of the attempt's opening `%%`. */
	readonly from: number;
	/** Exclusive UTF-16 end offset of the consumed comment or stray opener token. */
	readonly to: number;
	readonly lineIndex: number;
	readonly lineNumber: number;
	readonly reason: InlineParserFailureReason;
	readonly sigil: '.' | '!' | '~' | null;
	/** Populated when `reason === 'no-assignment'` (§5.1 rule 4). */
	readonly hasSingleColon: boolean;
	/** Underlying `classify()` error reason when `reason === 'invalid-classifier'`. */
	readonly classifierErrorReason?: ClassifierErrorReason | undefined;
}

/** Complete output of parsing a Markdown document through the Unified Scanner and Inline Parser. */
export interface InlineParseResult {
	readonly scan: UnifiedScanResult;
	readonly segments: readonly InlineParseSegment[];
	readonly properties: readonly ParsedRhizomeProperty[];
	readonly positionMarkers: readonly ParsedPositionMarker[];
	readonly dataviewProperties: readonly ParsedDataviewProperty[];
	readonly failures: readonly InlineParserFailureReport[];
}
