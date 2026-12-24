import type {
	FileScalarFieldName,
	ObjectCollectionName,
	ProseFieldName,
	StringCollectionName,
} from './collection-schema';
import type {
	NumericInterval,
	ParsedComparisonOperator,
	QueryBaseComparisonOperator,
	QueryComparisonOperator,
} from './comparison-operator';
import type { EpistemicStateKeyword } from './epistemic-4vl';
import type { DurationUnit } from './temporal-shift';

export type {
	NumericInterval,
	ParsedComparisonOperator,
	QueryBaseComparisonOperator,
	QueryComparisonOperator,
};

/**
 * UTF-16 code-unit offsets and 1-based line/column coordinates.
 * `startOffset` is inclusive (0-based); `endOffset` is exclusive (0-based, `endOffset >= startOffset`).
 */
export interface SourceSpan {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly startLine: number; // 1-based
	readonly startColumn: number; // 1-based
}

export type SearchAST =
	| MatchAllNode
	| LogicalNode
	| NotNode
	| TagFilterNode
	| SearchProseNode
	| PredicateNode
	| ThresholdCompareNode
	| CollectionBlockNode
	| ScopeGraphFilterNode
	| PropertyGraphFilterNode;

export interface MatchAllNode {
	readonly type: 'MATCH_ALL';
}

export interface LogicalNode {
	readonly type: 'LOGICAL';
	readonly operator: 'AND' | 'OR';
	readonly implicit?: boolean;
	readonly parenthesized?: boolean;
	readonly children: readonly SearchAST[];
	readonly span?: SourceSpan;
}

export interface NotNode {
	readonly type: 'NOT';
	readonly child: SearchAST;
	readonly span?: SourceSpan;
}

export interface TagFilterNode {
	readonly type: 'TAG_FILTER';
	/** Lowercased tag body without leading `#`. */
	readonly tag: string;
	readonly rawTag: string;
	readonly span?: SourceSpan;
}

export type SearchProseItemAST =
	| {
			readonly kind: 'phrase';
			readonly value: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'tag';
			readonly tag: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  };

export interface SearchProseNode {
	readonly type: 'SEARCH_PROSE';
	readonly items: readonly SearchProseItemAST[];
	readonly near: number | null;
	readonly fuzzy: boolean;
	readonly span?: SourceSpan;
}

export type QuerySubjectAST =
	| {
			readonly kind: 'property';
			readonly key: string;
			readonly rawKey: string;
			readonly explicitNamespace: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'classifier';
			readonly rawClassifier: string;
			readonly explicitNamespace: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'file_field';
			readonly field: FileScalarFieldName;
			readonly rawPath: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'prose_field';
			readonly field: ProseFieldName;
			readonly rawPath: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'string_collection';
			readonly collection: StringCollectionName;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'object_collection';
			readonly collection: ObjectCollectionName;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'collection_field';
			readonly collection: ObjectCollectionName;
			readonly field: string;
			readonly rawPath: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'item_field';
			readonly field: string;
			readonly span?: SourceSpan;
	  };

export type QueryArithmeticOperator = '*' | '/' | '%' | '+' | '-';

export interface QueryUncertainExpr {
	readonly kind: 'uncertain';
	readonly arity: 1 | 2 | 3;
	readonly isPercentEvent: boolean;
	readonly minExpr: QueryScalarExpr | null;
	readonly lowExpr: QueryScalarExpr;
	readonly likelyExpr: QueryScalarExpr | null;
	readonly highExpr: QueryScalarExpr;
	readonly maxExpr: QueryScalarExpr | null;
	readonly exprOrdinal: number;
	readonly raw: string;
	readonly span?: SourceSpan;
}

export type QueryScalarExpr =
	| { readonly kind: 'null'; readonly span?: SourceSpan }
	| {
			readonly kind: 'boolean';
			readonly value: boolean;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'number';
			readonly value: number;
			readonly isPercent?: boolean;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'string';
			readonly value: string;
			readonly quoted: true;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'wikilink';
			readonly target: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| { readonly kind: 'temporal'; readonly raw: string; readonly span?: SourceSpan }
	| {
			readonly kind: 'duration';
			readonly amount: number;
			readonly unit: DurationUnit;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'regex';
			readonly pattern: string;
			readonly flags: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'subject';
			readonly subject: QuerySubjectAST;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'this';
			readonly raw: string;
			readonly segments: readonly string[];
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'query';
			readonly raw: string;
			readonly queryName: string;
			readonly segments: readonly string[];
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'import';
			readonly raw: string;
			readonly segments: readonly string[];
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: QueryScalarExpr;
			readonly rhs: QueryScalarExpr;
			readonly parenthesized?: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'range';
			readonly lhs: QueryScalarExpr;
			readonly rhs: QueryScalarExpr;
			readonly raw: string;
			readonly parenthesized?: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'array';
			readonly elements: readonly QueryScalarExpr[];
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| QueryUncertainExpr;

export type QueryRhsOperandAST = QueryScalarExpr;

export type QueryThresholdOperator = '==' | '!=' | '<' | '<=' | '>' | '>=';

export type QueryPredicateOpAST =
	| { readonly kind: 'bare'; readonly subject: QuerySubjectAST }
	| {
			readonly kind: 'epistemic';
			readonly subject: QuerySubjectAST;
			readonly state: EpistemicStateKeyword;
			readonly negated: boolean;
	  }
	| {
			readonly kind: 'compare';
			readonly lhs: QueryScalarExpr;
			readonly operator: QueryComparisonOperator;
			readonly rhs: QueryScalarExpr;
			readonly opSpan?: SourceSpan;
	  };

export interface PredicateNode {
	readonly type: 'PREDICATE';
	readonly predicate: QueryPredicateOpAST;
	readonly span?: SourceSpan;
}

export interface ThresholdCompareNode {
	readonly type: 'THRESHOLD_COMPARE';
	readonly condition: SearchAST;
	readonly operator: QueryThresholdOperator;
	readonly threshold: QueryScalarExpr;
	readonly conditionOnLeft: boolean;
	readonly opSpan?: SourceSpan;
	readonly span?: SourceSpan;
}

export interface CollectionBlockNode {
	readonly type: 'COLLECTION_BLOCK';
	readonly collection: ObjectCollectionName;
	readonly rawCollection: string;
	readonly filter: SearchAST;
	readonly span?: SourceSpan;
}

export type GraphScopeName = 'links' | 'embeds' | 'backlinks' | 'mentions';

export type GraphDirection = 'outgoing' | 'incoming';

export interface HopBounds {
	readonly minHops: number;
	readonly maxHops: number;
	readonly unbounded: boolean;
	readonly raw: string;
}

export type GraphTargetAST =
	| { readonly kind: 'subquery'; readonly ast: SearchAST; readonly span?: SourceSpan }
	| {
			readonly kind: 'query_ref';
			readonly raw: string;
			readonly queryName: string;
			readonly span?: SourceSpan;
	  }
	| { readonly kind: 'this_ref'; readonly raw: string; readonly span?: SourceSpan };

export interface ScopeGraphFilterNode {
	readonly type: 'SCOPE_GRAPH_FILTER';
	readonly scope: GraphScopeName;
	readonly rawScope: string;
	readonly direction: GraphDirection;
	readonly hops: HopBounds;
	readonly target: GraphTargetAST;
	readonly span?: SourceSpan;
}

export type PropertyGraphSelectorAST =
	| { readonly kind: 'key'; readonly key: string; readonly rawKey: string }
	| { readonly kind: 'classifier'; readonly rawClassifier: string };

export interface PropertyGraphFilterNode {
	readonly type: 'PROPERTY_GRAPH_FILTER';
	readonly selector: PropertyGraphSelectorAST;
	readonly direction: GraphDirection;
	readonly hops: HopBounds;
	readonly target: GraphTargetAST;
	readonly span?: SourceSpan;
}
