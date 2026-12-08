---
◊Rhizome:
  "001": "Do not index or query."
---

# Property Types and Coercion

Rhizome resolves user property types through a **three-rung precedence model** that honors explicit Obsidian property settings while allowing zero-configuration numeric, boolean, and temporal queries on unassigned vault properties without mutating `.obsidian/types.json`.

---

## 1. Three-Rung Property Type Precedence

| Rung  | Source                                              | Scope                                        | Pass-1 & Coercion Behavior                                                                                                    |
| :---- | :-------------------------------------------------- | :------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| **1** | Explicit `.obsidian/types.json` assignment          | Authoritative across frontmatter and inline  | Strict Pass-1 type checking (`ERROR_TYPE_MISMATCH`, `ERROR_INVALID_OPERATOR_FOR_TYPE`); incompatible values become `INVALID`. |
| **2** | One-way Frontmatter → Inline propagation            | Unassigned keys with frontmatter occurrences | Vault-wide widening semilattice join from YAML frontmatter constrains inline occurrences; inline values never override YAML.  |
| **3** | Per-occurrence assessment & runtime target coercion | Unconstrained unassigned occurrences         | Infers numbers, booleans, and ISO dates/datetimes per occurrence; compares commutatively against typed query/Liquid operands. |

### Rung 1 — Explicit `.obsidian/types.json` (Strict)

When a property key (matched case-insensitively, including the base key extracted by `classify()`) is explicitly assigned in `.obsidian/types.json` (`text`, `multitext`, `number`, `checkbox`, `date`, or `datetime`):

- Both YAML frontmatter and inline occurrences (`single`, `pair`, `bare`, `dataview`) coerce strictly to that registered type during normalization.
- Comparing a Rung-1 property against an incompatible literal (for example, `.due > 42` when `due` is registered as `date`) fails Pass 1 immediately with `ERROR_TYPE_MISMATCH`.

### Rung 2 — One-Way Frontmatter → Inline Propagation

When a key has no entry in `.obsidian/types.json`, Rhizome inspects all non-vacuous YAML frontmatter occurrences of that key across indexed vault notes and computes an order-independent **widening semilattice join**:

- Empty/null values (`null`, `""`, `[]`) are neutral identity elements.
- Identical concrete types preserve that type (`T ⊔ T = T`).
- `date ⊔ datetime = datetime`.
- Conflicting scalar types (for example, `number` on one note and `text` on another) widen to `text`.
- Any `multitext` (array) occurrence widens conflicting scalar types to `multitext`.

Propagation is **strictly one-way** (frontmatter → inline):

- In [[Examples/Project Atlas|Project Atlas]], frontmatter `priority: 1` establishes `priority` as `number`.
- In [[Examples/Project Borealis|Project Borealis]], inline `%%.priority:: TBD%%` inherits that Rung-2 `number` expectation and normalizes to `INVALID` (preserving the raw string `"TBD"` for display while evaluating `.priority is invalid` to `TRUE`), whereas inline occurrences never alter how frontmatter YAML scalars are typed.

### Rung 3 — Per-Occurrence Automatic Assessment

When neither Rung 1 nor Rung 2 constrains an occurrence:

1. **YAML frontmatter occurrences** preserve YAML's parsed scalar/array types:
   - Unquoted YAML numbers (`4.8`, `-12`) → `number`
   - Unquoted YAML booleans (`true`, `false`) → `checkbox`
   - YAML arrays → `multitext`
   - Unquoted or quoted day-precision ISO strings matching `^\d{4}-\d{2}-\d{2}` (`2026-12-15`, `2026-11-28T09:30`) → `date` or `datetime`
   - Explicitly YAML-quoted numeric or boolean strings (`"4.8"`, `"true"`, `"007"`) and year-month/code strings (`"4000-12"`) remain `text`.
2. **Standalone inline occurrences** (`single`, `pair`, `bare`, `dataview`) assess trimmed string content:
   - Finite JSON-style numbers (`^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$`) → `number`. Multi-digit leading-zero strings such as `007` or `0042` (as in `%%.catalogId:: 0042%%` on [[Examples/Book - Designing Data-Intensive Applications|Designing Data-Intensive Applications]]) remain `text` so padded identifiers are never silently stripped of leading zeros.
   - Case-insensitive `true` / `false` → `checkbox` (`boolean`).
   - Day-precision ISO `date` and `datetime` strings (`^\d{4}-\d{2}-\d{2}...`) → `date` / `datetime` (keeping `"4000-12"` as `text`).
   - Everything else remains `text`.

---

## 2. Symmetric Scalar Projection

Coerced property values project back onto both `note.properties.<key>` and `note.locations.properties` (`note | locations: "properties"`) as native JavaScript scalars regardless of whether the property was written in YAML frontmatter or inline in prose:

- `number` → JS `number` (`4.8`, `1`)
- `checkbox` → JS `boolean` (`true`, `false`)
- `date` / `datetime` → normalized ISO `string` (`"2026-12-15"`, `"2026-11-28T09:30"`)
- Vacuous (`""`, `null`, `Null`, `NULL`) → `null`
- `invalid` → raw fallback scalar so user text is never lost when rendered via `{{ note.properties.priority }}`

Because projection is symmetric, Liquid output (`{{ note.properties.edition }}`), `| sort:`, `| agg:`, `| table`, `| list`, and `| json` treat frontmatter and inline properties identically.

---

## 3. Harmonized Runtime Target Coercion

Across `{% query %}`, `| where:`, `| reject:`, `{% if %}`, and `◊` inline expressions, unassigned Open-World properties support `==`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `matches`, and `is` without Pass-1 `ERROR_TYPE_MISMATCH` on the property (even when zero notes in the vault define that property yet, which cleanly evaluates to `VACUOUS`).

When comparing two operands at runtime:

- Valid JSON-number strings, `true`/`false` strings, and ISO temporal strings (including `"2026-Q4"` and `"2026-W49"` when paired with a temporal operand or duration shift) narrow commutatively toward a typed counterpart (`4.8 > 4.3` → `TRUE`; `"4.8" > 4.3` → `TRUE`; `34 == "34"` → `TRUE`).
- Temporal equality (`==`) is strictly **directional interval containment** (`LHS ⊆ RHS`): `2026-10-22 == 2026-10` and `@today == .window` (where `window: 2026-Q4`) evaluate to `TRUE`, whereas `2026-10 == 2026-10-22` evaluates to `FALSE` across `{% query %}`, `| where:`, `{% if %}`, and `◊` inline expressions.
- Four-digit year integers (`1000..9999`) paired with a temporal operand coerce to that calendar year interval.
- Leading-zero identifier strings (`"007" == 7`) and non-coercible text outliers — both in direct comparisons (`"TBD" != 4.3`, `"TBD" > 0`) and inside arithmetic or 9-unit duration shifts (`.actual > .budget * 1.1` when `budget: "TBD"`, or `.due <= .start + 3w` when `start: "soon"`) — evaluate to **`4VL INVALID`** rather than `FALSE` or throwing a fatal template error, while `/ 0` and `% 0` propagate **`4VL VACUOUS`**.
- For `contains` and `matches`, numeric and boolean scalars stringify canonically (`4.8` → `"4.8"`, `true` → `"true"`).
- When an unassigned occurrence evaluates to `INVALID` during a query comparison, arithmetic operation, or duration shift, Rhizome records a query-scoped `DOC_INVALID_PROPERTY_VALUE` coercion warning visible in `rhizome-sample` Explain Plan callouts.
