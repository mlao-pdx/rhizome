import type { CompiledClassifierSelector } from '../scanner/classifier-selector';
import type {
	CollectionSubfieldExprDomain,
	FileScalarFieldName,
	ObjectCollectionName,
	ProseFieldName,
	StringCollectionName,
} from './collection-schema';
import type { DurationSpanValue } from './duration-algebra';
import type { RuntimeCoercibleOperand } from './target-coercion';
import type { DurationStep } from './temporal-shift';
import type {
	DateInterval,
	NormalizedDocument,
	NumericInterval,
	ObsidianPropertyType,
	QueryArithmeticOperator,
} from './types';

export type ScalarExprValue =
	| RuntimeCoercibleOperand
	| { readonly kind: 'duration'; readonly span: DurationSpanValue; readonly raw: string }
	| {
			readonly kind: 'numeric_interval';
			readonly interval: NumericInterval;
			readonly raw: string;
	  };

export type ScalarOutcome =
	| { readonly state: 'value'; readonly value: ScalarExprValue }
	| { readonly state: 'vacuous' }
	| { readonly state: 'invalid' }
	| { readonly state: 'host_vacuous' }
	| { readonly state: 'query_empty' };

export type CompiledSubjectPlan =
	| {
			readonly kind: 'property';
			readonly key: string;
			readonly propType: ObsidianPropertyType;
			readonly unassigned: boolean;
	  }
	| {
			readonly kind: 'classifier';
			readonly selector: CompiledClassifierSelector;
			readonly propType: ObsidianPropertyType;
			readonly wildcardKey: boolean;
			readonly unassigned: boolean;
	  }
	| {
			readonly kind: 'file_field';
			readonly field: FileScalarFieldName;
			readonly propType: ObsidianPropertyType;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
	  }
	| {
			readonly kind: 'prose_field';
			readonly field: ProseFieldName;
	  }
	| { readonly kind: 'string_collection'; readonly collection: StringCollectionName }
	| { readonly kind: 'object_collection'; readonly collection: ObjectCollectionName }
	| {
			readonly kind: 'collection_field';
			readonly collection: ObjectCollectionName;
			readonly field: string;
			readonly propType: ObsidianPropertyType;
			readonly isArray: boolean;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly exprDomain?: CollectionSubfieldExprDomain | undefined;
	  }
	| {
			readonly kind: 'item_field';
			readonly field: string;
			readonly propType: ObsidianPropertyType;
			readonly nullable: boolean;
			readonly isArray: boolean;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly exprDomain?: CollectionSubfieldExprDomain | undefined;
	  };

export type CompiledScalarExpr =
	| {
			readonly tier: 1;
			readonly kind: 'constant';
			readonly outcomes: readonly ScalarOutcome[];
			readonly singleNumber: number | null;
			readonly singleInterval: DateInterval | null;
			readonly singleDurationSpan: DurationSpanValue | null;
			readonly singleDurationSteps: readonly DurationStep[] | null;
			readonly closedWorldSubject: boolean;
			readonly isExplicitSet?: boolean;
			readonly isCollection?: boolean;
			readonly isHeterogeneousArrayLiteral?: boolean;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'this_tree_order';
			readonly hostPath: string | null;
			readonly expectedPropType: ObsidianPropertyType | null;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'this_dynamic_plane2';
			readonly hostDoc: NormalizedDocument;
			readonly segments: readonly string[];
			readonly expectedPropType: ObsidianPropertyType | null;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: boolean;
			readonly isCollection: boolean;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'query_ref';
			readonly queryName: string;
			readonly segments: readonly string[];
			readonly expectedPropType: ObsidianPropertyType | null;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'tier2_binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'tier2_range';
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly raw: string;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'tier2_array';
			readonly elements: readonly CompiledScalarExpr[];
			readonly closedWorldSubject: false;
			readonly isExplicitSet: true;
			readonly isHeterogeneousArrayLiteral: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'subject';
			readonly subject: CompiledSubjectPlan;
			readonly closedWorldSubject: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'tier3_binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'tier3_range';
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly raw: string;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'tier3_array';
			readonly elements: readonly CompiledScalarExpr[];
			readonly closedWorldSubject: boolean;
			readonly isExplicitSet: true;
			readonly isHeterogeneousArrayLiteral: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'tier3_uncertain';
			readonly arity: 1 | 2 | 3;
			readonly isPercentEvent: boolean;
			readonly minExpr: CompiledScalarExpr | null;
			readonly lowExpr: CompiledScalarExpr;
			readonly likelyExpr: CompiledScalarExpr | null;
			readonly highExpr: CompiledScalarExpr;
			readonly maxExpr: CompiledScalarExpr | null;
			readonly exprOrdinal: number;
			readonly raw: string;
			readonly timeZone: string;
			readonly closedWorldSubject: false;
	  };

export type StaticExprDomainHint = 'number' | 'temporal' | 'duration' | 'checkbox' | 'text' | null;

export const MAX_COMBINED_OUTCOMES = 256;
