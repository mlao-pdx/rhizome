# Rhizome Editor Ergonomics, Commands, & Autocomplete: Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, workspace leaf, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **EditorZone** (`'fence-info' | 'template-outer' | 'rhizome-script' | 'query-body' | 'inline-lozenge' | 'inline-property' | 'task-line' | 'inert'`) is the exact syntactic cursor classification computed in $O(\text{block})$ / $O(\text{line})$ by Rhizome's shared CodeMirror 6 region resolver (`resolveEditorZone`) across Markdown notes, raw partial/layout files, inline `` `◊ ...` `` spans, inline property comments, and opt-in task lines.
- **CompletionRegistry** is the single pure-TypeScript metadata catalog co-located in `src/core/templates/` and `src/core/search/` (zero `obsidian` or DOM imports; zero duplicated keyword lists in `src/adapters/`) declaring active tags, filters, `<ArgList>` option signatures, closed enum vocabularies, `@` temporal anchors, `@*` runtime globals, and closed-world Drop/collection subfields.
- **RhizomeLanguageSuggest** is an Obsidian `EditorSuggest` (`this.registerEditorSuggest()`) driving context-sensitive grammar, follow-up, and zero-disk-IO vault/index completions across EditorZones `fence-info`, `template-outer`, `rhizome-script`, `query-body`, `inline-lozenge`, and `inline-property`.
- **RhizomeIconSuggest** is the specialized Lucide icon and `15`-token theme-color `EditorSuggest` defined in `docs/spec/Icon.md` (§5), registered ahead of `RhizomeLanguageSuggest` so `"..." | icon` and `| icon: color: ...` value slots resolve with first-match priority.
- **RhizomeInlineSuggest** is the prose backtick shortcut `EditorSuggest` (`` `lo `` / `` `loz `` $\to$ `` `◊ ` ``) shipped in the Baseline.
- **RhizomeTaskSuggest** is the opt-in `task-line` `EditorSuggest` defined in `docs/spec/Task Management.md` (§5.4), active strictly when `RhizomeSettings.tasksEnabled === true`.

---

## Five Syntactic Activation Zones (`resolveEditorZone`)

Every keystroke handler (`EditorView.inputHandler`, `Prec.high` `Tab` / `Enter` / `Backspace` keymaps), `@codemirror/lint` quick-fix provider, authoring command, and `EditorSuggest.onTrigger` delegates cursor classification to a single shared region resolver over five activation zones:

| Zone                                                     | Surface                                                                                                                  | Resolved `EditorZone` Variants & Boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Zone 1 — Fenced Rhizome Codeblocks**                   | Top-level `rhizome` and `rhizome-sample` fenced codeblocks in any `.md` note (including `${rhizomeFolder}/templates/**`) | - `fence-info`: On the opening fence line (` ```rhizome[-sample] ... `).<br/>- `template-outer`: Inside `{{ ... }}` or `{% ... %}` delimiters (or at block-tag `Enter` positions) outside raw, comment, script, and query spans.<br/>- `rhizome-script`: Inside delimiter-free `{% rhizome %}` ... `{% endrhizome %}` bodies outside `#` line comments and nested `query ... endquery` blocks.<br/>- `query-body`: Inside `{% query <name> %}...{% endquery %}` or script `query <name> ... endquery` bodies outside `{% # ... %}` comments.<br/>- `inert`: Plain Markdown text between Liquid delimiters, `{% raw %}...{% endraw %}`, `{% # ... %}` / `#` comments, closing fences, or nested fences inside blockquotes/lists where fenced codeblock execution does not apply. |
| **Zone 2 — Raw `partials/` & `layouts/` Files**          | Post-frontmatter bodies of `.md` files inside `${rhizomeFolder}/partials/**` and `${rhizomeFolder}/layouts/**`           | Treated directly as un-fenced Rhizome template bodies (`docs/spec/One-time Templates.md` §Terminology): leading YAML frontmatter (`--- ... ---`) resolves to `inert`, and the entire post-frontmatter body resolves into `template-outer`, `rhizome-script`, `query-body`, or `inert` using the exact Zone 1 scanner rules without requiring ` ```rhizome ` code fences.                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Zone 3 — Inline `` `◊ ...` `` Expressions**            | Single- or multi-backtick `` `◊ ...` `` inline code spans in prose, headings, lists, callouts, and GFM table cells       | Resolves to `inline-lozenge` with `{ isTableRow: boolean, backtickCount: number }` whenever the span lies outside YAML frontmatter, fenced/indented codeblocks, `%%...%%` / `<!--...-->` comments, and `$...$` / `$$...$$` math. On GFM table rows (`isTableRow === true`), `\\\|` is unescaped to `\|` prior to lexical/trigger inspection so pipelines and `~min\\\|low, high~` walls analyze identically to prose spans.                                                                                                                                                                                                                                                                                                                                                     |
| **Zone 4 — Prose Inline Properties & `PositionMarkers`** | Obsidian `%%...%%` comments and standalone `- key::` list lines outside excluded Unified Scanner ranges                  | Resolves to `inline-property` across `single` (`%%. ... %%`, `%%! ... %%`), `pair` headers (`%%~ ... ::%%`), `bare` non-task list property prefixes (`- key::`), and `0..3`-space standalone `PositionMarker` lines (`%%[.!]? ◊prepend ... %%` / `◊append`); plain prose outside these carriers resolves to `inert`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Zone 5 — Markdown Task Lines (Opt-In)**                | Tier-1 and Tier-4 `TASK_LINE_RE` lines outside YAML frontmatter, fenced/indented code, inline code, and comments         | Resolves to `task-line` **if and only if** `settings.tasksEnabled === true` (and the cursor is outside inline `` `◊ ...` `` or `%%...%%` spans on that line, which resolve to Zone 3 / Zone 4 first). When `settings.tasksEnabled === false`, Markdown task lines resolve to `inert` for all task-specific triggers (`docs/spec/Task Management.md` §1.1, §5.4).                                                                                                                                                                                                                                                                                                                                                                                                                |

---

## 1. Paired Openers, Eat-on-Close Overtype, & Stateless `Tab` Delimiter-Hop (Category 1)

All Category 1 typing aids execute synchronously in CodeMirror 6 (`EditorView.inputHandler` + `EditorState.transactionFilter` / `keymap` in Source mode and Live Preview), freeze cleanly during active IME composition (`view.composing === true`), and combine each paired insertion into a single Undo transaction.

### 1.1 Liquid Output, Tag, Trim, & Inline-Comment Pairing (Zones 1 & 2)

1. **Output tag `{{ ^ }}` & symmetric `-` whitespace-trim upgrade:**
   - Typing `{` immediately after `{` in `template-outer` (outside string literals, `{% raw %}`, and comments—including raw `partials/` and `layouts/` bodies) produces `{{ ^ }}` with single internal spaces around the caret (consuming a single trailing `}` if Obsidian's core _Auto pair brackets_ setting already inserted `{^}`, or wrapping a single-line non-empty selection `<sel>` as `{{ <sel> }}`).
   - Typing `-` immediately at `{{^ }}` upgrades both delimiters symmetrically to `{{- ^ -}}`.
2. **Control/comment tag `{% ^ %}` & `-` / `#` upgrades:**
   - Typing `%` immediately after `{` in `template-outer` (consuming any auto-paired closing `}` from `{^}`) inserts `{% ^ %}` (never leaving a stray trailing `}` as `{% ^ %}}`).
   - Typing `-` immediately at `{%^ %}` upgrades both sides symmetrically to `{%- ^ -%}`.
   - Typing `#` immediately at `{%^ %}` (or inside `query-body` after `{` + `%`) produces `{% # ^ %}` so inline comments stay properly spaced on both sides.
3. **`Enter` auto-closing on the `10` paired block tags:**
   - Pressing `Enter` when the cursor sits at the end of an unclosed opening block tag from the closed `10`-tag set **`{query, if, for, case, capture, heading, callout, block, rhizome, raw}`** inserts an indented interior line (`<indent>\t^`) followed by `<indent><closer>` on the next line:
     - **Outer template (`template-outer`):** Matches `{%[-]? <tag>\b...[-]?%\}` at the end of the current line and emits `{% end<tag> %}` (or `{%- end<tag> %}` when the opener closed with `-%}`).
     - **Delimiter-free script (`rhizome-script`):** Matches `<tag>\b...` on a non-comment script line for the script-nestable subset (`query`, `if`, `for`, `case`, `capture`, `heading`, `callout`, `block`) and emits bare `end<tag>`.
   - Auto-closing is suppressed whenever a matching `end<tag>` at the same nesting depth already exists below inside the active codeblock or partial/layout file.

### 1.2 Expression-Scoped `~^~`, `/^/`, `.(` + `^)`, & Prose `%%` Aids (Zones 1–4)

1. **Uncertain literal `~^~`:**
   - Typing `~` in scalar expression-start position inside `template-outer` (`{{ ... }}`, `{% ... %}`), `rhizome-script`, `query-body`, `inline-lozenge`, the value slot after `::` inside `single` (`%%.k:: ^%%` / `%%!k:: ^%%`) `inline-property` carriers, or `(Effort:^)` in `task-line` (when `tasksEnabled === true`) inserts `~^~`.
   - Never activates in plain Markdown prose, `pair` (`%%~k::%%...%%%%`) content, `bare` (`- k:: ...`) lines, or string literals, keeping CommonMark `~~strikethrough~~` and prose `~approx` completely untouched.
2. **Contextual regex literal `/^/`:**
   - Typing `/` strictly in `RegexLiteral` slot position—immediately after `matches` (and comparison operators where `RegexLiteral` lexes in `query-body`, `template-outer`, `rhizome-script`, and `inline-lozenge`) or at element-start inside `| content: ..., exclude: [/^/]`—inserts `/^/`.
   - Never activates after a value/identifier (`a / b` division) or inside quoted strings (`"Notes/Ch 1.md"`).
3. **Classifier selector `.(` $\to$ `.(` + `^)`:**
   - Typing `(` immediately after `.` (`note.(`, `this.(`, `properties.(`, `query.<name>.(`, or leading `.(` in `query-body`, `template-outer`, `rhizome-script`, and `inline-lozenge`) pairs `.(` + `^)`, consuming any duplicate `)` from Obsidian's _Auto pair brackets_ setting.
4. **Prose `inline-property` & `PositionMarker` aids (`docs/spec/Rendering, Editor, and Sidebar Specification.md` §2.3):**
   - Outside excluded Unified Scanner ranges: `%%.` $\to$ `%%.^%%`, `%%!` $\to$ `%%!^%%`, and `%%~` $\to$ `%%~^::%%%%%%`.
   - Typing `:` twice inside `%%~key^::%%%%%%` steps over the pre-inserted `::%%` into the content slot (`%%~key::%%^%%%%`).
   - Typing `%` immediately before a closing `%%` inside a `.` or `!` inline property (`%%.progress:: 50^%%` $\to$ `%`) inserts `"% "` (`%%.progress:: 50% ^%%`) so percentage values never fuse with `%%` into a malformed `%%%` closer run.

### 1.3 Eat-on-Close Overtype, Empty-`Backspace` Cleanup, Stateless `Tab` Hop, & GFM Table `\|` Escaping

1. **Eat-on-close overtype:** Typing `}`, `%`, `~`, `/`, `)`, `:`, or `` ` `` when the characters immediately after a collapsed cursor already form the matching closing token (`}}` / ` }}`, `%}` / ` %}`, `~`, `/`, `)`, `::%%`, `%%`, `%%%%`, or closing `` ` `` on `` `◊ ...` ``) advances the caret over the existing closer rather than inserting a duplicate delimiter.
2. **Symmetric empty-pair `Backspace`:** Pressing `Backspace` with a collapsed cursor inside an empty paired skeleton (`{{ ^ }}`, `{{- ^ -}}`, `{% ^ %}`, `{%- ^ -%}`, `{% # ^ %}`, `~^~`, `/^/`, `.(` + `^)`, `%%.^%%`, `%%!^%%`, or `%%~^::%%%%%%`) removes the entire empty pair cleanly.
3. **Stateless `Tab` delimiter-hop (popup-yield safe):**
   - Active **only** when (a) the selection is a single collapsed cursor and (b) **no `EditorSuggest` popup is currently open** (`!hasOpenEditorSuggestPopup()`, so `Tab` / `Enter` popup acceptance always wins when suggestions are visible).
   - When the characters immediately after the caret (allowing a single optional space before `}}`, `-}}`, `%}`, `-%}`, or `%%`) match one of Rhizome's closing delimiters—`}}` / `-}}`, `%}` / `-%}`, `::%%` (jumping from `%%~k^::%%%%%%` to `%%~k::%%^%%%%`), `%%%%`, `%%`, closing `~` of `~...~`, or the closing backtick run of `` `◊ ...` ``—`Tab` advances the caret immediately past that closing delimiter (`return true`).
   - At every other cursor position (including line-start indentation on list items and task lines), the handler returns `false` so Obsidian's native `Tab` indentation / list-nesting behavior executes unchanged.
4. **GFM table-row `|` $\to$ `\|` auto-escaping inside `` `◊ ...` `` (Zone 3):**
   - When typing an unescaped `|` inside `inline-lozenge` on a GFM Markdown table row (`isTableRow === true`, preceded by an even number of `\` characters), `inputHandler` inserts `\|` automatically so filter pipes (`` `◊ .statusIcon \| icon` ``) and hard support walls (`` `◊ ~0\|10, 20, 50~` ``) never split the enclosing GFM table cell.

---

## 2. Static Grammar `EditorSuggest` & Contextual Follow-Ups (Categories 2 & 4)

### 2.1 Single `@core` Completion Metadata Registry

To prevent drift between language implementation and editor autocomplete, `CompletionRegistry` lives in `@core` (`src/core/templates/` and `src/core/search/`) alongside the language definitions:

- Unit parity tests assert 1:1 coverage between `CompletionRegistry` and:
  1. Every active tag registered in `rhizome-core-tags.ts` (and retired-tag exclusion),
  2. Every active filter registered in `src/core/templates/index.ts` (including sync vs. async/block flags and `<ArgList>` option schemas),
  3. Every `file.*` scalar field (including `file.order` from Stage `5.5e`) and `OBJECT_COLLECTION_SCHEMAS` subfield in `src/core/search/collection-schema.ts`, and
  4. Every `@` temporal anchor and `@*` runtime binding in `rhizome-context-scope.ts`.
- Post-Core filters register into `CompletionRegistry` only when their implementation chunk lands: `visualize` in **Chunk `P.1`** (`docs/spec/Visualize.md`) and `tasks` in **Chunk `T.3`** (`docs/spec/Task Management.md` §5.3).

### 2.2 `Enter`-Safe Opening-Fence Completion (`fence-info`)

On a top-level backtick/tilde fence opening line (`^ {0,3}(`{3,}|~{3,})rhizome...`):

1. **Incomplete language prefix (` ```r ` .. ` ```rhizom `):** Triggers `EditorSuggest` offering `rhizome` (_Reactive or template codeblock_) and `rhizome-sample` (_Sample preview & explain walkthrough workbench_).
2. **Exact ` ```rhizome ` or ` ```rhizome-sample ` (zero trailing `-` or space):** `onTrigger` **must return `null`**. When a user finishes typing ` ```rhizome ` and immediately presses `Enter` to start writing the block body, no popup intercepts `Enter`—CodeMirror inserts the newline immediately.
3. **Hyphenated workbench prefix (` ```rhizome- ` .. ` ```rhizome-sampl `):** Offers `[rhizome-sample]`.
4. **Fence arguments after trailing space (` ```rhizome[-sample] ^ `):**
   - Suggests `from ""` (inserting `from "^"` with the caret inside the quotes and immediately chaining into Vault `.md` path completion, omitted if `from` is already present on the fence line).
   - Suggests `active` and `closed` (`TabMode` flags; omitted if `active` or `closed` is already present on the fence line).

### 2.3 Static Grammar Triggers (Category 2)

| Slot                                                                             | Active Zones                                                       | Suggested Items & Context Filtering                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Opening & statement tags** (`{% ^ %}` and statement-start in `rhizome-script`) | `template-outer`, `rhizome-script`                                 | Active tags from `docs/spec/Template Syntax.md` §5: `query`, `export` (top-level pure blocks only; suppressed inside nested blocks or blocks already using `target`/`frontmatter`/`prompt`/`suggest`/`cursor`), `import`, `target`, `frontmatter`, `heading`, `callout`, `cursor`, `prompt` (suppressed inside `for`), `suggest` (suppressed inside `for`), `rhizome` (`template-outer` only), `echo`, `if`, `case`, `for`, `assign`, `capture`, `render`, `layout` (top-level only), `block`, and `raw` (`template-outer` only).<br/>Context-gated continuation & closer tags: `elsif`, `else`, `endif` inside open `if`; `when`, `else`, `endcase` inside open `case`; `else`, `break`, `continue`, `endfor` inside open `for`; and the innermost unclosed `end<tag>` (`endquery`, `endcapture`, `endheading`, `endcallout`, `endblock`, `endrhizome`, `endraw`) boosted to rank `#1`. Retired tags (`unless`, `comment`, `include`, `liquid`, `tablerow`, `cycle`, `increment`, `decrement`) are never offered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Filter names** (`\| ^`, or `\\\| ^` in GFM table `inline-lozenge`)             | `template-outer`, `rhizome-script`, `inline-lozenge`               | All active core filters (`docs/spec/Template Syntax.md` §6; `visualize` added in `P.1`, `tasks` added in `T.3`).<br/>**Surface gating:** Inside `inline-lozenge` and inside synchronous collection-filter item closures (`where:`, `reject:`, `has:`, `sort:`, `group:`, `map:`, `pick:`, `table:`, `cumulative:`, `pivot:`), omits async `content` and block-level output filters (`plot`, `visualize`, `tasks`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **`19` `@` temporal anchors & `@*` runtime globals** (`@^`)                      | `query-body`, `template-outer`, `rhizome-script`, `inline-lozenge` | **All 4 expression zones:** `@now`, `@today`, `@yesterday`, `@tomorrow`, `@lastday`, `@thisday`, `@nextday`, `@lastweek`, `@thisweek`, `@nextweek`, `@lastmonth`, `@thismonth`, `@nextmonth`, `@lastquarter`, `@thisquarter`, `@nextquarter`, `@lastyear`, `@thisyear`, `@nextyear` (`19` anchors), plus `@import.`.<br/>**`inline-lozenge` additionally:** `@vault`, `@tz`, `@language`, `@platform`.<br/>**`template-outer` & `rhizome-script` additionally:** `@vault`, `@tz`, `@language`, `@platform`, `@trigger`, `@template`, `@target`, `@frontmatter`, `@input`, `@created`, `@active`, `@selection`, `@selections`, `@clipboard`, plus `@loop` inside `{% for %}` and `@item` (`+ @prev, @next` when downstream of `\| window`) inside collection-filter item expressions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Closed-world structural dot-paths**                                            | `query-body`, `template-outer`, `rhizome-script`, `inline-lozenge` | - `file.` $\to$ `path`, `parent`, `name`, `basename`, `extension`, `created`, `modified`, `size`, `order`.<br/>- `this.` (and note variables) $\to$ `file`, `properties`, `tags`, `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `locations` (`.locations.` $\to$ `properties`, `tags`, `aliases`).<br/>- Collection subfields (`<col>.^` and correlated `<col> { ^ }`): `headings` (`text`, `level`, `origin`); `tasks` (`text`, `status`, `symbol`, `done`, `priority`, `planned`, `started`, `due`, `ended`, `completed`, `cancelled`, `duration`, `effort`, `recurrence`, `created`, `modified`, `id`, `dependsOn`, `blocked`, `tags`, `origin`); `links` / `embeds` (`target`, `path`, `subpath`, `label`, `source`, `property`, `origin`); `blocks` (`id`, `origin`); `backlinks` (`path`, `count`, `origin`).<br/>- `@loop.` $\to$ `index`, `index0`, `rindex`, `rindex0`, `first`, `last`, `length`, `prev`, `next`, `parentloop`.<br/>- `@platform.` $\to$ `isDesktop`, `isMobile`, `isMacOS`, `isWin`, `isLinux`, `isIosApp`, `isAndroidApp`, `isPhone`, `isTablet`, `isSafari`.<br/>- Uncertain & shaping Drops: `.mean`, `.p5`, `.p50`, `.p80`, `.p95`, `.min`, `.max`, `.start`, `.end`, `.duration`, `.true`, `.match`, `.false`, `.early`, `.late`, `.both`; `GroupByBucket` (`.name`, `.items`, `.size`, `.groups`); `TreeNode` (`.item`, `.children`, `.depth`, `.size`); `DriverRow` (`.driver`, `.link`, `.share`, `.rho`, `.lowOutcome`, `.highOutcome`, `.swing`, `.polarity`, `.items`). |
| **Epistemic checks, duration/`%` suffixes, & query clauses**                     | `query-body`, `template-outer`, `rhizome-script`, `inline-lozenge` | - After `is ` or `is not `: `null`, `present`, `missing`, `valid`, `invalid`.<br/>- Immediately after a numeric literal in expression/offset position (`@today+7^`, `~2^`): `9` duration units (`d`, `w`, `mo`, `q`, `y`, `h`, `min`, `s`, `ms`) + `%`.<br/>- Inside `query-body` only: `search("")` (+ kwargs `near:`, `fuzzy:` $\to$ `0`, `1`, `2`), graph arrows (`-> { }`, `<- { }`, `->*`, `<-*`, `-> this`, `-> query.`), and closed string enums on `tasks.status` (`"todo"`, `"in_progress"`, `"done"`, `"cancelled"`, `"non_task"`) and `tasks.priority` (`"highest"`, `"high"`, `"medium"`, `"normal"`, `"low"`, `"lowest"`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **`PositionMarker` directives**                                                  | `inline-property`                                                  | On `0..3`-space standalone lines immediately after `%%`, `%%.`, or `%%!` (with optional space): `◊prepend` and `◊append`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **`<ArgList>` option keys & closed enums**                                       | `template-outer`, `rhizome-script`, `inline-lozenge`               | Suggests remaining unused named option keys (`cutoff:`, `mode:`, `marker:`, `fold:`, `multiple:`, `sum:`, `count:`, `avg:`, `min:`, `max:`, `value:`, `empty:`, `exact:`, `allowFalse:`, `by:`, `roots:`, `id:`, `direct:`, `subpath:`, `size:`, `page:`, `alt:`, `style:`, `currency:`, `sign:`, `side:`, `at:`, `ellipsis:`, `tz:`, `left:`, `center:`, `right:`, `markers:`, `level:`, `color:`, `exclude:`, `transclude:`, `title:`, `target:`, `top:`, `unit:`, `early:`, `late:`, `both:`, plus `prompt` scalar types `text:`, `multiline:`, `number:`, `checkbox:`, `date:`, `datetime:` and `sort` direction modifiers `asc` / `desc`) and closed string-literal enums in value position (`target` `mode:`, `callout` `fold:`, `number` `style:`/`sign:`, `trim` `side:`, `replace`/`remove` `at:`, `truncate` `by:`, `uri` `mode:`, `date` presets, `duration` `style:`, `list` `markers:`, and the `17` `content` `exclude:` tokens).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### 2.4 High-Probability Follow-Up Affordances & Contextual Ranking (Category 4)

1. **Mandatory `as <TargetPath>` prompt after non-path expressions:** Inside named-binding `<ArgList>` slots (`pick`, `group` rollups, `cumulative`, `pivot` row key, `content` section enrichments, `frontmatter`, `prompt`, `suggest`, and `export`) where the Universal `as` Omission Rule cannot derive a leaf key—immediately after a literal (`"Book" ^`), classifier selector (`.(Frodo > Act 1) ^`), or parenthesized expression (`(file.size / 1024) ^`)—offers `as ` at rank `#1` so authors never hit Pass-1 missing-`as` errors.
2. **Statement skeletons (`for` & `assign`):** Accepting `for` inserts `for ^ in ` (with `Tab` advancing past `in` into the collection slot); accepting `assign` inserts `assign ^ = `.
3. **Small-sample prior chaining after `| estimate`:** Typing `|` immediately after `| estimate` boosts `default: ~, , ~` (placing the caret on `low` inside `| default: ~^, , ~`) to rank `#1` so `n < 3 -> null` historical series pair naturally with calibrated Hubbard priors.
4. **Sequence neighbor promotion after `| window`:** Inside any lazy collection filter downstream of `| window` in the same pipeline, boosts `@prev` and `@next` to the top of `@` suggestions.
5. **Shaping-to-terminal-renderer boost:** Typing `|` immediately after a shaping filter (`group`, `pivot`, `pick`, `cumulative`, `tree`) ranks terminal output filters (`table`, `list`, `heading`, plus `visualize` once Chunk `P.1` lands) ahead of scalar math/text filters.
6. **Explicit confidence thresholds on uncertain predicates:** Immediately after a parenthesized comparison over an `UncertainSpec` property or `~...~` literal (`(.finish <= 2027-03-15) ^`), offers explicit confidence thresholds (`>= 90%`, `>= 80%`, `>= 50%`).

---

## 3. Live Index- & Vault-Backed Catalog `EditorSuggest` (Category 3)

### 3.1 `.suggestion-item.mod-complex` Rendering & `EditorSuggest` Registration Order

1. **Idiomatic Obsidian popup anatomy:** Every suggestion row adds `.mod-complex` to `el`, caps results at `limit = 50`, ranks/highlights matches via `prepareFuzzySearch()` + `renderResults()`, and renders icons via `setIcon(iconEl, iconId)` (`0` icon-catalog or timezone/currency bytes bundled into `main.js`):
   - `<div class="suggestion-icon">`: Contextual Lucide icon (property-type icon, tag/filter/anchor glyph, callout icon, or color swatch).
   - `<div class="suggestion-content"><div class="suggestion-title">`: Canonical token or path highlighted via `renderResults()`, with optional `<div class="suggestion-note">` signature/summary.
   - `<div class="suggestion-aux"><span class="suggestion-note">`: Category badge (`Property · number`, `Filter`, `Partial`, `Export · [[Assumptions]]`, `Tag`, etc.).
2. **Deterministic registration order in `RhizomePlugin.onload()`:**
   1. `RhizomeIconSuggest` (`docs/spec/Icon.md` §5) — matches `"..." | icon`, `| icon: color: ...`, expression-start `icon`, and prose `` `icon `` first.
   2. `RhizomeInlineSuggest` — matches prose `` `lo `` / `` `loz ``.
   3. `RhizomeLanguageSuggest` — handles Categories 2, 3, and 4 across Zones 1–4.
   4. `RhizomeTaskSuggest` (Post-Core Track `T`, `docs/spec/Task Management.md` §5.4) — handles Zone 5 (`task-line`) when `settings.tasksEnabled === true`.

### 3.2 Zero-Disk-IO Vault & Index Catalogs

All Category 3 lookups read strictly from in-memory caches (`MetadataTypeManager`, `FrontmatterTypeTracker`, `NormalizedDocumentCache`, `BodyScanCache`, `ExportGraph`, `Vault.getMarkdownFiles()`, and `rhizome-analysis-cache.ts`) with **zero `Vault.read()` / `Vault.cachedRead()` disk reads** on keystrokes:

1. **Vault property keys with Obsidian Lucide property-type icons:**
   - **Triggers:** After `.` or `properties.` inside `query-body`, `template-outer`, `rhizome-script`, and `inline-lozenge` (**never** after `.` in plain Markdown prose), at key start inside `.(^)` / `properties.(^)`, and at key start inside Zone 4 `inline-property` carriers (`%%.^`, `%%!^`, `%%~^`, and standalone non-task `- ^` lines once `::` or a property prefix is being authored).
   - **Source & type resolution:** Deduplicated union of `.obsidian/types.json` (`app.metadataTypeManager`), `FrontmatterTypeTracker` (Rung 2 propagated types), and `NormalizedDocumentCache` property keys, prioritized with properties present on `this` (`ThisNote`) ranked above vault-wide properties when `this` is known.
   - **Icons & insertion:** Renders Obsidian's Lucide property-type icon (`pilcrow` / `text`, `binary` / `hash` for `number`, `calendar` for `date`, `clock` for `datetime`, `check-square` for `checkbox`, `list` for `multitext`) and type label. In expression dot-paths, keys containing whitespace or non-identifier characters insert quoted `."space key"` (or `["space key"]` on non-dot receivers); in Zone 4 inline property carriers, inserts unquoted `space key:: `.
2. **Classifier algebra `>` context segments:**
   - **Triggers:** After `>` inside `.(key > ^)`, `properties.(key > ^)`, `%%.key > ^`, `%%!key > ^`, and `%%~key > ^`.
   - **Source:** Observed context strings from `NormalizedDocumentCache` (`NormalizedPropertyLocation.contexts`), scoped first to contexts co-occurring with the active base property key(s) in the current classifier term and falling back to all vault contexts on wildcard `* > ^`.
3. **Partials & unbound partial parameters (`{% render %}`):**
   - In `{% render "^" %}` (or `render "^"` in `rhizome-script`), lists `.md` files under `${rhizomeFolder}/partials/` as relative partial identifiers (stripping `${rhizomeFolder}/partials/` and `.md`).
   - After `,` in `{% render "card", ^ %}`, reads the target partial's cached Pass-1 analysis (`scope-analyzer.ts` free-variable set) and suggests unbound parameter names as `<param>: `.
4. **Layouts & `{% block %}` slot names (`{% layout %}` / `{% block %}`):**
   - In `{% layout "^" %}`, lists `.md` files under `${rhizomeFolder}/layouts/` as relative layout identifiers.
   - In `{% block ^ %}` inside a template whose top-level AST declares `{% layout "<layoutPath>" %}`, suggests `<name>` slots declared via `{% block <name> %}` in that layout's cached Pass-1 AST (filtering out blocks already defined in the child template).
5. **`ExportGraph` `<ExportPath>`s & reserved `rhizome.*` system schema:**
   - In `{% import ^ %}` and `@import.^`, completes all live exported leaf paths and namespace prefixes in `ExportGraph` (displaying the owning `[[Note]]` basename in `.suggestion-aux`), alongside reserved `rhizome.*` paths when present or referenced.
   - In `{% export <Expr> as rhizome.^ %}` (and `@import.rhizome.^`), statically completes the reserved system export schema (`docs/spec/Exports and Imports.md` §1.3 & `docs/spec/Task Management.md` §4.4): `rhizome.calendar.workdays`, `rhizome.calendar.hemisphere` (`"northern"` | `"southern"`), `rhizome.calendar.seasons` (`"meteorological"` | `"astronomical"`), `rhizome.calendar.observedHolidays` (`"none"` | `"nearestWeekday"` | `"followingMonday"`), `rhizome.calendar.holidays.<builtInHoliday>`, existing user `rhizome.calendar.<category>.*` prefixes, and (once Track `T` lands) `rhizome.tasks.briefing`.
6. **Vault `.md` note paths & folders (`from "^"` & `{% target "^" %}`):**
   - In fence `from "^"`, completes existing vault `.md` note paths (`app.vault.getMarkdownFiles()`, excluding `app.vault.configDir`).
   - In `{% target "^" %}`, completes existing `.md` note paths (for `prepend` / `append` / `if_missing`) and vault folder prefixes ending with `/` (for new-note creation).
7. **Target-note `PositionMarker` labels (`marker: "^"`):**
   - In `{% target "<staticPath>", mode: "prepend" | "append", marker: "^" %}`, looks up `<staticPath>` in `BodyScanCache` and completes deduplicated `PositionMarker.label` strings matching the active `◊prepend` / `◊append` mode(s).
8. **Local Pass-1 AST symbols (`rhizome-analysis-cache.ts`):**
   - Reuses the editor's incremental Pass-1 codeblock analysis (`getCachedCodeBlockAnalysis`) to complete:
     - `query.<name>` from `{% query <name> %}` / script `query <name>` declarations in the enclosing codeblock or layout,
     - `@input.<deep.path>` from `{% prompt %}` and `{% suggest %}` `as <TargetPath>` declarations across the enclosing template and layout, and
     - Local variables bound prior to the cursor via `{% assign %}`, `{% capture %}`, `{% for <ident> %}`, and `{% import ... as <VarPath> %}`.
9. **Static-target `#Heading` & `^block-id` subpaths:**
   - Inside `| content: "^"`, `| wikilink: subpath: "^"`, and `| embed: subpath: "^"` when the piped receiver resolves statically to `this` (host note or fence `from "<path>"` note) or a static note literal, suggests `#<heading.text>` and `^<block.id>` from `NormalizedDocumentCache`.
10. **Fenced `#tag` completion (`query-body` & `template-outer`):**
    - When typing `#<prefix>` inside `query-body` (`#tag` clauses and `search(..., #tag)`) or inside `#`-prefixed tag literals in `template-outer` (where Obsidian's built-in prose tag suggest suppresses inside fenced codeblocks), completes vault tags from `MetadataCache` / `NormalizedDocumentCache` (skipping cleanly if a native `.suggestion-container` is already open).
11. **Obsidian callout types (`{% callout "^" %}`):**
    - Completes standard Obsidian callout type identifiers (`note`, `abstract`, `info`, `todo`, `tip`, `success`, `question`, `warning`, `failure`, `danger`, `bug`, `example`, `quote`, and Rhizome's `uncertain`) with their corresponding Lucide callout icons.
12. **Zero-bundle `Intl` timezones & ISO-4217 currencies:**
    - Completes `Intl.supportedValuesOf('timeZone')` (ranked with active `@tz` and `"UTC"` at top) inside `| date: ..., tz: "^"`, and `Intl.supportedValuesOf('currency')` inside `| number: ..., currency: "^"` (guarded with `typeof Intl.supportedValuesOf === 'function'` and `try/catch` fallback to `["UTC"]` / `[]` on thin WebViews).

---

## 4. Authoring Commands & `@codemirror/lint` Quick-Fix `Diagnostic.actions`

### 4.1 User-Bindable Authoring Commands (Zero Default Hotkeys)

Per `AGENTS.md`, **no command defines `Command.hotkeys`**—every command below ships with zero default keybindings so users bind keys solely in Obsidian's _Hotkeys_ settings:

| Command ID                       | Command Palette Title                    |  Chunk   | Availability (`checkCallback` / `editorCheckCallback`) & Behavior                                                                                                                                                                                                                                                                                                      |
| :------------------------------- | :--------------------------------------- | :------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `insert-inline-expression`       | **Insert inline expression**             | Baseline | Active in any Markdown editor: inserts `` `◊ ^` `` (consuming adjacent auto-paired backticks) on empty cursor, or wraps selection as `` `◊ <selection>` `` (`N + 1` backticks when selection contains backticks).                                                                                                                                                      |
| `reset-template-preview-inputs`  | **Reset template preview inputs**        |  `4.2`   | Active whenever `ActiveNote` is inside `TemplateDirectory` and holds a stored `CollectTemplateInputs` `@input` / `@created` preview snapshot (`docs/spec/One-time Templates.md`): clears the in-memory snapshot for `ActiveNote.path` and refreshes open reactive preview panes for that Template.                                                                     |
| `wrap-selection-inline-property` | **Wrap selection as inline property**    |  `5.1`   | Active in Markdown editors outside excluded scanner ranges (`docs/spec/Rendering, Editor, and Sidebar Specification.md` §2.3): wraps non-empty selection `<sel>` as `%%~^::%%<sel>%%%%` with the caret placed in the key/classifier slot (or inserts `%%.^%%` on an empty cursor).                                                                                     |
| `cycle-inline-visibility-mode`   | **Cycle inline visibility mode**         |  `5.1`   | Active when the caret sits on or inside a Rhizome inline property (`~`, `.`, `!`, `bare`) or standalone `PositionMarker` (`plain`, `.`, `!`): lossless structural conversion cycling `.` $\to$ `!` $\to$ `~` $\to$ `.` on inline properties (preserving key, classifier contexts, tags, and value) and `plain` $\to$ `.` $\to$ `!` $\to$ `plain` on `PositionMarkers`. |
| `toggle-whitespace-trimming`     | **Toggle template whitespace trimming**  |  `5.6a`  | Active when the caret sits inside or touches a `{{ ... }}` or `{% ... %}` tag in Zone 1 (`template-outer`) or Zone 2 (`partials/` / `layouts/`): cycles symmetric whitespace trimming `{{ expr }}` $\leftrightarrow$ `{{- expr -}}` or `{% tag %}` $\leftrightarrow$ `{%- tag -%}` while preserving relative caret offset.                                             |
| `toggle-sample-workbench`        | **Toggle sample workbench on codeblock** |  `5.6a`  | Active when the caret is anywhere inside a top-level `rhizome` or `rhizome-sample` fenced codeblock: flips the opening fence language token `rhizome` $\leftrightarrow$ `rhizome-sample` in a single transaction while preserving `from "..."`, `active` / `closed`, body text, and cursor offset.                                                                     |
| `toggle-block-comment`           | **Toggle comment in Rhizome block**      |  `5.6a`  | Active in Zone 1 (`template-outer`, `rhizome-script`, `query-body`) and Zone 2 (`partials/`, `layouts/`): toggles `# ` line prefixes inside `rhizome-script` and wraps/unwraps `{% # ... %}` per selected line (or current line) inside `template-outer` and `query-body`.                                                                                             |

### 4.2 1-Click `@codemirror/lint` Quick-Fix `Diagnostic.actions`

Wherever Pass-1 validation (`src/adapters/codemirror/rhizome-lint.ts`) or inline scanner linting diagnoses a syntax error or hazard with a deterministic 1:1 rewrite, Rhizome attaches a CodeMirror 6 `Diagnostic.actions` button (`{ name, apply(view, from, to) }`) rendered directly inside the hover/lint tooltip:

1. **Legacy keyword & operator rewrites (`query-body`, `template-outer`, `rhizome-script`, `inline-lozenge`):**
   - `@this` $\to$ **`Replace with 'this'`**; `@query.<name>` $\to$ **`Replace with 'query.<name>'`**.
   - Single `=` in Query comparisons $\to$ **`Replace with '=='`**; uppercase `AND` / `OR` / `NOT` $\to$ **`Lowercase operator`** (`and` / `or` / `not`); `nil` $\to$ **`Replace with 'null'`**.
   - Unspaced binary minus (`.score -5`, `.due -7d`) $\to$ **`Add space around '-'`** (`.score - 5`, `.due - 7d`).
   - Legacy `file.ext` / `file.ctime` / `file.mtime` $\to$ **`Replace with 'file.extension'` / `'file.created'` / `'file.modified'`**, and leading empty classifier `.( > X)` $\to$ **`Insert wildcard '*'` (`.* > X`)**.
2. **Template quote-purity, retired tag, & retired filter rewrites:**
   - Static string literal in property-key filter slot (`| sort: "file.basename"`, `| map: ".title"`) $\to$ **`Remove quotes`** (`file.basename`, `.title` — or `."space key"` when spaces require dot-quoting).
   - `{% unless <cond> %}` ... `{% endunless %}` $\to$ **`Convert to 'if not'`**; `{% comment %}` ... `{% endcomment %}` $\to$ **`Convert to '{% # ... %}'`**; `| wikilink: embed: true` $\to$ **`Convert to '| embed'`**.
   - Direct 1:1 retired filter names (`| body` $\to$ `| content`, `| compact` $\to$ `| where: (@item is not null)`).
3. **Reserved `rhizome.*` system export typo fixes:**
   - Single-edit-distance typos on reserved `rhizome.*` domains or keys (e.g., `rhizome.calender.workdays` $\to$ `rhizome.calendar.workdays`, `rhizome.calendar.hemispere` $\to$ `rhizome.calendar.hemisphere`) attach **`Change to '<canonicalPath>'`**.
4. **Prose `inline-property` & `PositionMarker` quick-fixes (Chunk `5.1`, `Rendering, Editor, and Sidebar Specification.md` §2.4):**
   - Single-colon `no-assignment` (`%%.status: draft%%`) $\to$ **`Change ':' to '::'`**.
   - `text-after-header` on `~` (`%%~status:: draft%%`) $\to$ **`Move value into '~' content` (`%%~status::%%draft%%%%`)**.
   - Closer `%`-run / escape hazard (`%%.pct:: 50%%%`) $\to$ **`Insert space before '%%'` (`50% %%`)**.
   - `invalid-position-marker` (`%% ◊preprend %%`, `%%! ◊apend %%`) $\to$ **`Change to '◊prepend'` / `'◊append'`**.

---

## 5. Decision Record

### `I001` — Unified Editor Autocomplete Architecture, Popup Surface, & Registry Ownership

````mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome provide context-aware autocomplete,<br/>paired delimiters, and quick-fixes across codeblocks, partials,<br/>inline expressions, inline properties, and task lines?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Custom @codemirror/autocomplete tooltip UI<br/>with adapter-local keyword arrays"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Separate per-feature EditorSuggest scanners<br/>without shared zone classification"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Native Obsidian EditorSuggest + shared 5-zone resolver<br/>backed by a single @core CompletionRegistry"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Direct CM6 CompletionContext control<br/>inside codeblock extensions"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Clashes visually and on Tab/Enter/Esc with<br/>Obsidian's native .suggestion-container popups"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Adapter string lists drift silently when tags,<br/>filters, or collection fields change in @core"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Uses idiomatic Obsidian EditorSuggest,<br/>prepareFuzzySearch, and setIcon"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Duplicated line/fence regexes misfire inside<br/>query blocks, raw blocks, GFM tables, or prose '.'"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Omits raw partials/ and layouts/ files<br/>that have no surrounding code fences"]

  P003 pro003@-- "+" --> P007
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>One 5-zone resolver handles fences, raw partials/layouts,<br/>GFM table ◊ spans, %% properties, and opt-in tasks"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Unit-verified @core CompletionRegistry guarantees<br/>1:1 parity across tags, filters, and Drop schemas"]
  P003 pro006@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Zero-disk-IO catalog reads keep keystroke<br/>latency mobile-safe on 20k-note vaults"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Requires deterministic EditorSuggest registration<br/>order and popup-aware Tab delimiter-hop guard"]

  P010 thus001@---> C001("(Rev 1.0)<br/>Raw partials/ and layouts/ post-frontmatter bodies resolve as Zone 2 template-outer without fences")
  P011 thus002@---> C002("(Rev 1.0)<br/>visualize and tasks register in @core CompletionRegistry only when Chunks P.1 and T.3 land")
  P013 thus003@---> C003("(Rev 1.0)<br/>Exact ```rhizome returns null onTrigger and Tab hops delimiters only when no suggestion popup is open")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
````
