# Rhizome Prose Hierarchy & Unlinked Mentions (`prose` & `mentions`): Specification

## Terminology

Obsidian terms such as note, frontmatter, alias, backlink, callout, and vault are assumed to be understood. Syntax elements and code symbols used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **QueryEligibleNote** is any `.md` vault note outside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), outside `RhizomeSettings.excludedFolders`, outside `app.vault.configDir`, and without frontmatter opt-out `◊Rhizome: {"001": "Do not index or query."}`—matching `VaultIndexCoordinator.isIndexExcluded(path) === false`.
- **ProseHierarchyStats** is the deeply frozen closed-world `prose` metadata object attached lazily via sidecar projection onto `VaultQueryMatch.prose` (`words`, `sentences`, `paragraphs`, `sentenceWords`, and `paragraphSentences`) while leaving `NormalizedDocument` (`NormalizedDocumentCache`) completely unchanged.
- **PackedProseHierarchy** is the compact Plane-2 persistence representation stored alongside `PersistedProseRecord` in `'prose_index_cache'` (`body-scan-idb.ts`): `sentenceWords: Uint16Array` (word count of each non-empty prose sentence in document order) and `paragraphSentenceCounts: Uint16Array` (sentence count of each non-empty prose paragraph/block in document order).
- **MentionRef** is a deeply frozen `{ readonly path: string }` closed-world record representing an indexed `QueryEligibleNote` (`path`) whose masked prose contains at least one whole-word phrase match of a target note's `file.basename` or non-empty `aliases`, **excluding** the target note itself and **excluding** any note that already resolves a link or embed to the target note in `BacklinkIndex`.
- **MentionIndex** (`src/adapters/mention-index.ts`) is the lazy, in-memory Plane-2 sidecar resolver that joins `ProseIndex` (`ProseScanPlane`), `NormalizedDocument` target surfaces (`file.basename` + `aliases`), and `BacklinkIndex` (`BacklinkSnapshot`) on demand—recording zero character or line locations and touching zero disk files at query time.

---

## 1. Language Surface & Data Model (`prose` & `mentions`)

### 1.1 Closed-World Document Model (`13`-Field `VaultQueryMatch`)

`VaultQueryMatch` (`src/core/templates/types.ts`) expands from `11` to `13` enumerable closed-world root fields (`file`, `aliases`, `tags`, `cssclasses`, `headings`, `links`, `embeds`, `blocks`, `tasks`, `properties`, `backlinks`, **`prose`**, **`mentions`**, plus the non-enumerable Stage-2 `locations` getter)—while `NormalizedDocument` in `NormalizedDocumentCache` (`coreDigest`) retains its exact metadata-only fields so prose typing never invalidates `structuralBodyRev` or `coreDigest`:

1. **`prose` (`ProseHierarchyStats` — closed-world structured prose hierarchy):**

   ```ts
   export interface ProseParagraphSummary {
   	/** Total words (>= 1) across all sentences in this paragraph/block. */
   	readonly words: number;
   	/** Number of non-empty sentences (>= 1) in this paragraph/block. */
   	readonly sentences: number;
   	/** Word counts of each sentence in this paragraph/block in reading order. */
   	readonly sentenceWords: readonly number[];
   }

   export interface ProseHierarchyStats {
   	/** Total prose words across the note (sum of sentenceWords; >= 0). */
   	readonly words: number;
   	/** Total non-empty prose sentences across the note (sentenceWords.length; >= 0). */
   	readonly sentences: number;
   	/** Total non-empty prose paragraphs/blocks containing >= 1 word (>= 0). */
   	readonly paragraphs: number;
   	/** Flat document-order word counts per sentence (length === sentences). */
   	readonly sentenceWords: readonly number[];
   	/** Hierarchical per-paragraph breakdown (length === paragraphs). */
   	readonly paragraphSentences: readonly ProseParagraphSummary[];
   }
   ```
   - **Exact algebraic conservation invariants:**
     - `prose.sentences === prose.sentenceWords.length`
     - `prose.paragraphs === prose.paragraphSentences.length`
     - `prose.words === sum(prose.sentenceWords) === sum(p.words for p in prose.paragraphSentences)`
     - `prose.sentences === sum(p.sentences for p in prose.paragraphSentences)`
     - Concatenating `p.sentenceWords` across `prose.paragraphSentences` in order equals `prose.sentenceWords` element-for-element.
   - **Materialization efficiency:** On `ProseHierarchyStats`, `words`, `sentences`, and `paragraphs` are eager `number` scalars (`O(1)` read), while `sentenceWords` and `paragraphSentences` materialize lazily on first property access from the underlying `Uint16Array` slices (`PackedProseHierarchy`), caching and freezing the resulting JS arrays so queries that only inspect `prose.words` never allocate per-sentence or per-paragraph wrapper objects.

2. **`mentions` (`readonly MentionRef[]` — closed-world unlinked mention collection):**
   ```ts
   export interface MentionRef {
   	/** Vault-relative path of a QueryEligibleNote that mentions this note without linking to it. */
   	readonly path: string;
   }
   ```
   - **Location-free candidate semantics:** Unlike `links`, `headings`, `tasks`, or `backlinks`, `MentionRef` intentionally omits `origin`, `line`, `offset`, and `count`. Mentions answer strictly one question: _"Which indexed vault notes mention this note's name or aliases in prose and might need to be linked?"_
   - **Deterministic ordering:** Sorted ascending by UTF-16 code-point `path` (`a.path < b.path ? -1 : a.path > b.path ? 1 : 0`) so query digests and rendered lists are 100% deterministic across platforms and rebuilds.

### 1.2 Query Language Grammar & Semantics (`{% query %}`)

`prose.*` and `mentions` participate as first-class Closed-World (`2VL` `{TRUE, FALSE}`, except when combined with `/ 0` or an Open-World/virtual-`null` operand) subjects in `src/core/search/`:

1. **`Subject` grammar additions (`src/core/search/parser.ts`, regenerated via `npm run docs:railroad`):**

   ```ebnf
   Subject ::= "." ( Identifier | QuotedString | "(" Classifier ")" )
             | "properties." ( Identifier | QuotedString | "(" Classifier ")" )
             | "file." ( "path" | "parent" | "name" | "basename" | "extension" | "created" | "modified" | "size" | "nnOrder" )
             | "prose." ( "words" | "sentences" | "paragraphs" | "sentenceWords" )
             | CollectionName ( "." SubField )?
             | SubField
   ```
   - `PROSE_SCALAR_AND_ARRAY_FIELD_TYPES` (`collection-schema.ts`):
     - `prose.words`: `'number'` (scalar `>= 0`)
     - `prose.sentences`: `'number'` (scalar `>= 0`)
     - `prose.paragraphs`: `'number'` (scalar `>= 0`)
     - `prose.sentenceWords`: numeric array (`number[]`, supporting existential/set comparisons under Rhizome's unified operator algebra—e.g., `prose.sentenceWords > 40` matches notes containing at least one sentence longer than `40` words; `prose.sentenceWords is null` / `prose.sentenceWords is missing` / `prose.words == 0` matches prose-empty notes).
   - **Derived ratios in Query (Principle #4 — _Harmonized Expression Grammar_):** Because `prose.words`, `prose.sentences`, and `prose.paragraphs` are crisp numbers and `/ 0` cleanly propagates `VACUOUS` (`Filter Syntax.md` §2.1, §3.5), authors express average sentence length and paragraph density directly without dedicated synthetic fields:
     - Average words per sentence: `(prose.words / prose.sentences) > 25` (evaluates cleanly to `VACUOUS`—never `Infinity` or `TRUE` under `not`—when `prose.sentences == 0`).
     - Average sentences per paragraph: `(prose.sentences / prose.paragraphs) >= 4`.
   - **Pass-1 fix-it hints for guessed `file.*` count paths:** Writing `file.words`, `file.wordCount`, `file.sentences`, or `file.paragraphs` fails Pass 1 (`ERROR_UNKNOWN_FIELD` / `TEMPLATE_SYNTAX_ERROR`) with a direct 1-click quick-fix hint (`Use 'prose.words' instead of 'file.words'`, etc.), keeping `file.*` strictly for filesystem/binder attributes and `prose.*` for masked Markdown prose structure.
   - **Note on Open-World `.words` user properties:** Bare `.words` (`properties.words`) remains the user's Open-World frontmatter/inline property (e.g., a target word-count goal `words: 3000`), completely collision-free against closed-world `prose.words` (so `prose.words >= .words` compares actual drafted prose words against the note's target property!).

2. **`mentions` in `CollectionName` & `GraphScopeName`:**
   - Added to `OBJECT_COLLECTION_SCHEMAS` (`mentions: { path: { name: 'path', propertyType: 'text', nullable: false, isArray: false } }`), accepting singular legacy hint `mention` $\to$ `mentions` in `LEGACY_SCOPE_MIGRATION_HINTS` and `subject-lowering.ts`.
   - Added to `GRAPH_SCOPE_NAMES` (`'links' | 'embeds' | 'backlinks' | 'mentions'`):
     - **Directionality convention (exact parity with `backlinks`):** On a target note `doc`, `doc.mentions` lists the source notes `{ path }` that mention `doc` without linking to it—mirroring `doc.backlinks`, which lists the source notes `{ path, count, origin }` that link to `doc`:
       - `mentions -> this` (outgoing along `doc.mentions` edges: `doc` has `this` in `doc.mentions` $\iff$ `this` unlinked-mentions `doc`) selects **target notes mentioned inside `this` that `this` has not linked to yet** ("notes I mentioned in this draft that may need `[[wikilinks]]`").
       - `mentions <- this` (incoming along `doc.mentions` edges: `this` has `doc` in `this.mentions` $\iff$ `doc` unlinked-mentions `this`) selects **other vault notes that mention `this` without linking to `this`** ("incoming unlinked mentions of the current note", matching `backlinks <- this`!).
       - Correlated blocks and subfields work identically to `backlinks`: `mentions { path contains "Characters/" }`, `mentions.path contains "Atlas"`, `mentions is present` (at least one incoming unlinked mention), `mentions is missing` (`0` incoming unlinked mentions).
     - Supports full bounded hop quantifiers (`->`, `<-`, `->..N`, `<-1..2`, `->*`) via `VaultGraphSnapshot.getOrBuildMentionsAdj()` (`graph-evaluator.ts`).

### 1.3 Template Pipelines, Shaping Filters, & Inline `` `◊` `` Expressions

Across `{{ ... }}`, `{% if %}`, `{% assign %}`, `{% mock %}`, `{% export %}`, collection filters, and `` `◊ ...` `` inline spans:

1. **Hierarchical prose analytics & pacing idioms (zero imperative loops required):**
   - **Draft word/sentence/paragraph totals & rollups:**
     ```liquid
     {{ query.scenes | sort: file.nnOrder | group: .act, sum: prose.words as words, avg: (prose.words / prose.sentences) as avgSentenceLen | table }}
     ```
   - **Cumulative manuscript pacing:**
     ```liquid
     {{ query.scenes | sort: file.nnOrder | cumulative: sum: prose.words as runningWords | pick: file.basename as scene, prose.words as words, runningWords | table }}
     ```
   - **Long-sentence & cadence diagnostics on a note or across scenes:**
     - Longest sentence in each scene: `{{ scene.prose.sentenceWords | max }}`
     - Count of long (`> 35`-word) sentences in the current note: `` `◊ this.prose.sentenceWords | where: (@item > 35) | size` ``
     - Sentence-length cadence chart (`| visualize`): `{{ this.prose.sentenceWords | visualize: chart: "bars" }}`
     - Paragraph-level pacing table (words, sentences, and average sentence length per paragraph):
       ```liquid
       {{ this.prose.paragraphSentences | pick: words, sentences, (words / sentences | round: 1) as avgWords | table }}
       ```
2. **Joining & rendering `mentions` in Templates (`| targets`, `| wikilink`, `| lookup`):**
   - `| targets` (`src/core/templates/graph-filters.ts`) already extracts deduplicated `.path` strings from any `{ path: string }` record array (already used for `links` and `backlinks`), so `{{ this.mentions | targets | wikilink | list }}` and `{{ this.mentions | wikilink | list }}` emit clickable `[[Note]]` links out of the box!
   - Full note hydration via `| lookup`: `{{ this.mentions | lookup: query.allNotes, path }}` or directly querying `{% query unlinked %} mentions <- this {% endquery %}` / `{% query toLink %} mentions -> this {% endquery %}` yields full `VaultQueryMatch[]` rows ready for `| sort:`, `| group:`, `| table`, or `| list`.
3. **Closed-world root key protection (`FORBIDDEN_KEYS` / root guards):**
   - `prose` and `mentions` are added alongside `backlinks`, `file`, `properties`, `tags`, etc. in `CLOSED_WORLD_MATCH_ROOT_KEYS` (`reducer-utils.ts` / `rhizome-context-scope.ts`) so `| cumulative`, `| group`, `| pick`, and `| lookup ... as <TargetPath>` reject overwriting `prose` or `mentions` in Pass 1 (`TEMPLATE_SYNTAX_ERROR`).
   - `query-sampler.ts` (`rhizome-sample` linked-note retention) includes `row.mentions[].path` alongside `links`, `embeds`, and `backlinks` when topping up the `<= 500`-note sample bundle so `| lookup` joins over `mentions` stay referentially connected in `rhizome-sample`.
4. **Excluded, virtual, & live host notes:**
   - **Query-eligible indexed notes:** Project live `ProseHierarchyStats` and `MentionRef[]` from `ProseScanPlane` / `MentionIndex`.
   - **Index-excluded existing notes (`TemplateDirectory`, `excludedFolders`, `◊Rhizome` `"001"`):**
     - `prose`: Computed synchronously on demand for `this` / `@active` via `extractProseHierarchy(markdown, cache)` when host body text is available (or `EMPTY_PROSE_HIERARCHY_STATS` `{ words: 0, sentences: 0, paragraphs: 0, sentenceWords: [], paragraphSentences: [] }` otherwise).
     - `mentions`: Evaluates to `EMPTY_FROZEN_ARRAY` (`[]`) as an incoming target (since excluded notes are outside the vault graph), while `mentions -> this` inside an active draft note still resolves outgoing mentions if `this` is a `QueryEligibleNote`.
   - **Uncommitted virtual notes (`newNote` `CreateBlock`s & `@created`):** `prose` resolves from the staged body text (`extractProseHierarchy(stagedBody)`) and `mentions` resolves to `[]`.
   - **Missing `from "<path>"` targets (`NULL_MATCH_PROTO`):** `this.prose` resolves to `null` (`this.prose.words` $\to$ `null` / `VACUOUS`), and `this.mentions` resolves to `[]`.

---

## 2. Scanner & Masking Rules: Zero-Dependency Hierarchical Segmentation

### 2.1 Why Native `Intl.Segmenter` Over `maskMarkdownNoteForProse` (Zero Third-Party NLP Dependencies)

Rhizome computes `PackedProseHierarchy` (`sentenceWords` + `paragraphSentenceCounts`) and `ProseIndex` postings in `@core/scanner` **without** bundling external NLP libraries (such as `compromise`, which adds `42–275 KB` of English-only lexicon/POS rules to `main.js`, splits English contractions like `"don't"` into `2` words contrary to author expectations and `| words`, lacks Markdown block awareness, and fails on CJK/Thai/non-English scripts):

1. **Unified single-pass `Intl.Segmenter` integration (`src/core/scanner/prose-extractor.ts`):**
   - `extractNoteProse(text, cache, locale?)` expands context-free `` `◊ ...` `` inline expressions (pure literal expressions referencing zero `this`, `query`, `@import`, `@input`, or clock variables, preserving deterministic `(mtime, size)` IndexedDB caching while counting one-time `` `◊ "Lord Commander" | smallcaps` `` as `2` words and `` `◊ "star" | icon` `` as `0` words), runs `maskMarkdownNoteForProse`, and builds unified logical `blockSpans` shared identically between `search(...)`, `mentions`, and `prose.*`:
     - **Prose + Search blocks (`countAsProse = true`):** Paragraphs, ATX headings (`1` block per heading), non-task list items (sub-split on internal blank lines), blockquotes and callouts (`[!type][+-]?` header token wiped, custom callout title as its own block, and `>` bodies sub-split on blank `>` separator lines), and GFM table header + body rows (`1` block per non-delimiter row, skipping `| --- |` separator rows, with unescaped cell pipes `|` breaking sentences between cells while keeping co-occurring row cells under one `blockId`).
     - **Task blocks (`countAsProse = false`):** Task list items (`- [ ] ...` / `1. [x] ...` and indented task sub-bullets, with leading checkbox markers `[-*+] [.]`, task `(Key: Value)` metadata labels, and trailing `^block-id` anchors wiped) remain indexed in `blockSpans` / `ProseIndex` so `mentions` and `search(...)` discover character and concept references jotted inside TODO checklists, while contributing **`0` words, `0` sentences, and `0` paragraphs** to `prose.*` (`PackedProseHierarchy`).
   - Extending `extractNoteProse` to segment each normalized `blockSpan` slice with cached `Intl.Segmenter` instances (`BoundedLruMap`, defaulting to vault/app locale `resolveSafeLocale(language)` with deterministic regex fallback `FALLBACK_SENTENCE_RE` / `FALLBACK_WORD_RE` matching `segmenter-filters.ts`) computes both the 30-bit `ProseIndex` postings and `PackedProseHierarchy` in a **single pass**:
     - Every `seg.isWordLike === true` word segment advances `offsetInBlock` by `1` in `ProseIndex`, strips trailing English possessive suffixes (`'s`, `’s`, and plural trailing `'` / `’`) before `processProseTerm(...)` (so `"Aragorn's"` counts as `1` word slot and matches `"Aragorn"` in both `search("Aragorn")` and unlinked `mentions`, while unlocking CJK/Japanese/Thai segmentation across `search()` and `mentions`), and increments the active sentence word count when `countAsProse === true`.
2. **CMoS math, inline property, `#tag`, HTML, & Markdown delimiter normalization:**
   - **Math (CMoS scientific convention):** Display math blocks (`$$ ... $$`) are wiped to spaces (`0` words, treated like a figure/image). Non-empty inline math spans (`$...$`) emit **`1` word** into `prose.*` sentence/total counts while skipping `ProseIndex` term insertion so LaTeX command names (`\matrix`, `\beta`) never trigger false unlinked `mentions`.
   - **Tags & inline properties:** Inline `#tags` (`#scene`, `#pov/alice`) are wiped out of prose word tokens (`0` words; `search(#tag)` continues matching via `NormalizedDocument.locations.tags` against `blockSpans`). Hidden metadata (`%%.k:: v%%`, `%%!k:: v%%`, `PositionMarkers`, `%%~k::%%`...`%%%%` wrappers, and hidden Dataview `(key::` keys + closing `)`) is wiped (`0` words), whereas visible plain-text carriers (`bare` `- key:: value`, `pair` `~` values, and visible Dataview `[key:: value]`) are counted normally. Trailing `^block-id` anchors and bare `https://...` URLs are wiped.
   - **HTML & inline Markdown formatting:** Decorative `.rhizome-icon`, `.rhizome-dist`, `.rhizome-cmp`, `.rhizome-uncertain-inline`, `<svg>`, `<style>`, and `<script>` subtrees strip to `' '` (`0` words); remaining inline `<tag ...>` / `</tag>` syntax strips to `' '` while preserving inner text (`<u>`, `.rhizome-smallcaps`, `.rhizome-banner`, `<center>`, `<br>`); and non-block Markdown formatting delimiters (`==` + optional leading `{🔴,🟠,🟡,🟢,🔵,🟣}`, `**`, `*`, `__`, flanking `_`, `~~`, and punctuation `\` escapes) are stripped without breaking interior `snake_case` underscores so `_italic_` and `un*believable*` segment cleanly as single words.
   - **Sentence & paragraph emission:** Sentences are segmented within each `countAsProse` block via `Intl.Segmenter(locale, { granularity: 'sentence' })`. Only sentences containing **`>= 1` word** emit an entry into `sentenceWords`, and only blocks containing **`>= 1` non-empty sentence** increment `paragraphs` and emit a count into `paragraphSentenceCounts`.
   - **`Uint16Array` clamping & digest folding:** Individual sentence word counts and single-paragraph sentence counts clamp safely at `0xffff` (`65,535`), while `ProseHierarchyStats.words` and `prose.sentences` sum in standard IEEE-754 safe integers (`number`). `ExtractedNoteProse.proseDigest` (`xxhash64`) folds the resolved locale tag, `sentenceWords`, and `paragraphSentenceCounts`.

### 2.2 WikiLink Target & Embed Masking (`[[target|alias]]`, `![[embed]]`, & `![alt](url)`)

To ensure both `prose` word counts and `ProseIndex` (`search(...)` and `mentions`) reflect **visible prose text** rather than hidden file paths or embedded asset filenames:

1. **Piped WikiLinks (`[[Folder/Target Note|Visible Label]]` & table-escaped `[[Folder/Target Note\|Visible Label]]`):**
   - `maskInlineConstructsAndLinks` (`src/core/scanner/prose-masker.ts`) wipes the hidden target prefix `[[Folder/Target Note|` (or `\|`) and closing `]]` to spaces (preserving newlines and UTF-16 offsets), leaving **only** `Visible Label` in `maskedText`.
   - _Why this matters for both counts and `mentions`:_ Writing `[[Characters/Lord of the Rings/Aragorn|Strider]]` counts as **1 visible prose word** (`"Strider"`), not 6 path words, and prevents `"Lord"` / `"Rings"` in a hidden link path from triggering false unlinked mentions! Meanwhile, because Obsidian records `Aragorn.md` in `MetadataCache.resolvedLinks`, `BacklinkIndex` still marks the source note as already linked to `Aragorn.md`, suppressing `Aragorn` (and its alias `"Strider"`) from unlinked `mentions`.
2. **Unpiped WikiLinks (`[[Target Note#Heading]]` / `[[Target Note#^blockid]]` / `[[Folder/Target Note]]`):**
   - Wipes `[[` and `]]` delimiters (plus `#^blockid` suffixes on unpiped block links); if a `#Heading` subpath is present without `|`, keeps the visible text Obsidian displays (`Target Note Heading`) while `BacklinkIndex` excludes the resolved target from unlinked `mentions`.
3. **Media/Note Embeds (`![[image.png|400]]`, `![[Note#Section]]`, `![alt](image.png)`):**
   - Wipes `![[...]]` and `![...](...)` embed syntax in `maskInlineConstructsAndLinks` so embedded assets and transclusions neither inflate prose word counts nor pollute `ProseIndex` / `mentions`.

---

## 3. Unlinked `MentionIndex` Resolution Over `ProseIndex` & `BacklinkIndex`

### 3.1 Keep `BacklinkIndex` Pure; Join Lazily in `MentionIndex`

`BacklinkIndex` (`src/adapters/backlink-index.ts`) remains 100% synchronous, `TFile`-identity-keyed, and independent of `ProseScanPlane` so queries using only `backlinks` never wait on IndexedDB prose hydration or recompute on prose edits.

`MentionIndex` (`src/adapters/mention-index.ts`, `<= 300` LOC) sits alongside `ProseScanPlane` and `BacklinkIndex`, computing unlinked mentions lazily on demand:

```mermaid
flowchart LR
  Surf["Target Note T<br/>(T.file.basename + T.aliases)"] --> Tok["parseMentionSurface()<br/>(case-insensitive whole-word phrase tokens)"]
  Tok --> Trie["ProseIndex Radix Trie<br/>(rarest-token docId intersection +<br/>same-block phrase adjacency)"]
  Trie --> Cand["Candidate Mentioning Paths"]
  BL["BacklinkSnapshot.get(T)<br/>+ Self Path T.file.path"] --> Sub["Set Subtraction (Cand \ Linked)"]
  Cand --> Sub
  Sub --> Out["Frozen MentionRef[]<br/>({ path } sorted asc)"]
```

### 3.2 Surface Tokenization & Stopword Noise Guard (`parseMentionSurface`)

For any target `QueryEligibleNote` $T$, its candidate mention surfaces are `[T.file.basename, ...T.aliases]` (deduplicated case-insensitively after NFC + `.trim()`):

1. **Case-insensitive whole-word phrase tokenization (`Intl.Segmenter` + possessive stemming):**
   - Each surface string is tokenized using `ProseIndex`'s exact `Intl.Segmenter(locale, { granularity: 'word' })` word boundary rules (`isWordLike === true`, stripping trailing `'s` / `’s` and plural trailing `'` / `’` possessives before `processProseTerm`, and treating `*` as punctuation rather than a wildcard so note titles containing literal asterisks never run prefix scans).
   - Matching is **case-insensitive** and **whole-word** within a single logical block (`blockId`, including task list items so character/concept references inside TODO checklists surface in `mentions`):
     - A note titled `"Cat"` matches `"cat"`, `"Cat"`, and `"Cat's"` (`'s` stemmed onto the same single word slot), and **never** matches `"Category"`, `"scatter"`, or `"concatenate"`.
     - Multi-word titles and aliases (`"Project Atlas"`, `"Lord of the Rings"`) require all indexed content tokens to appear at their exact relative word-slot offsets (`off - delta`) inside the **same** paragraph/list/heading block (`unpackProseBlockId`), matching `ProseIndex` phrase semantics.
2. **Minimum specificity & stopword noise guard:**
   - Surfaces that yield **zero** indexed content tokens in `ProseIndex`—such as empty strings, pure punctuation, single-character aliases (`"X"`), pure decimal numbers (`"1984"`, `"42"`), or closed-class English stopword-only titles (`"It"`, `"Us"`, `"Her"`, `"The Who"`)—cannot be resolved via `ProseIndex` without scanning raw vault files or flooding every note in the vault with stopword noise, and therefore match `0` unlinked mentions.
   - Multi-word surfaces containing **at least one** indexed content token alongside stopwords (e.g., `"The Art of War"` $\to$ `["art" @ +1, "war" @ +3]`; `"To Kill a Mockingbird"` $\to$ `["kill" @ +1, "mockingbird" @ +3]`) **are** matched accurately via `ProseIndex`'s preserved stopword-gap offsets (anchoring relative to the first indexed token so leading stopwords like `"The"` at `+0` do not underflow block-start offset `0`).

### 3.3 Rarest-Token Posting Intersection & Caching

Unlike `ProseIndex.matchesDocument(doc, clause)` (which tests one `doc` against a query clause), `MentionIndex.getMentionsForTarget(targetDoc)` resolves all mentioning `docId`s for `targetDoc` in $O(\min_k |\text{postings}(t_k)|)$ time:

1. **Rarest-token-first driver:**
   - For each valid tokenized surface `tokens = [t_0, ..., t_{m-1}]`:
     - Look up `map_k = proseIndex.lookupExactTerm(t_k.term)` for each $k$. If any `map_k === null`, the surface matches `0` notes in $O(1)$.
     - If $m === 1$ (single content token, e.g., `" Aragorn "` or `"The Matrix"` where `"matrix"` is the sole content token at `relOffset = 1`): every live `docId` in `map_0.keys()` (whose posting has `offsetInBlock >= t_0.relOffset` when leading stopwords precede `t_0`) is an immediate match without unpacking full posting arrays!
     - If $m \ge 2$: pick `pivotMap` with the **smallest `.size`**, iterate `docId` in `pivotMap.keys()` (skipping `targetDoc`'s own `docId`, already-confirmed `docId`s for `targetDoc`, and `docId`s already in `linkedSourcePaths`), confirm `docId` exists in all other `map_k` in $O(1)$ `.has(docId)` checks, and run same-block shifted-anchor intersection (`off - (t_k.relOffset - t_0.relOffset)`) short-circuiting `true` on the first matching anchor.
2. **Backlink & self subtraction:**
   - Exclude `targetDoc.file.path` (a note never unlinked-mentions itself).
   - Exclude every active source `TFile.path` in `backlinkSnapshot.get(targetFile)` (any note that already has a resolved `[[wikilink]]`, `[markdown](link.md)`, frontmatter link, or `![[embed]]` to `targetFile`, regardless of alias/display text).
   - Exclude any tombstoned or index-ignored source path (`!isEligibleSource(sourcePath)`).
3. **Memoization & $O(1)$ warm hits:**
   - `MentionIndex` memoizes `targetPath -> MemoizedMentionEntry` (`{ surfaceKey, proseRev, backlinkProjRev, refs: readonly MentionRef[] }`) in a `Map` bounded to live `QueryEligibleNote` paths (evicted on `delete`/`rename`/`clear`):
     - When `proseScanPlane.revision` changed, only targets re-queried re-evaluate against the updated radix trie.
     - When only `backlinkIndex.projectionRevision` or a note's `links` changed (e.g., the user just turned an unlinked mention into `[[Target]]`!), `proseIndex` has the same `proseRev` (or updated masked text), and `MentionIndex` subtracts the updated backlink set in microseconds.
   - For outgoing `mentions -> this` (finding which vault notes are mentioned _inside_ a single note `S`, e.g., an active draft), `MentionIndex.getOutgoingMentionsFromSource(sourcePath)` scans `S`'s own `termTable` (`~100–500` unique terms in `PersistedProseRecord`) against an inverse `firstContentTerm -> TargetCandidate[]` directory built lazily over live `[basename, ...aliases]`, testing phrase adjacency only on candidate targets whose rarest/first content term actually occurs in `S`! Thus `mentions -> this` runs in **$O(|S\text{'s unique terms}|)$** (`< 0.5 ms`) rather than testing all `20,000` vault note titles!

---

## 4. Two-Plane Persistence, `SCANNER_SCHEMA_VERSION`, & Selective Reactivity

### 4.1 Plane-2 Persistence in `'prose_index_cache'` (`body-scan-idb.ts`)

1. **Zero Plane-1 churn invariant preserved:**
   - `scanNoteBody` (`src/core/scanner/body-scanner.ts`), `BodyScanResult`, `PersistedBodyScanRecord` (`'body_text_cache'`), `structuralBodyRev`, and `NormalizedDocumentCache` (`coreDigest`) remain **100% untouched** by prose hierarchy counts and mentions.
   - Ordinary prose typing in Live Preview / Source mode continues to leave `structuralBodyRev` unchanged, buffering on `ProseScanPlane`'s existing `PROSE_TYPING_DEBOUNCE_MS = 1000` ms idle timer.
2. **Compact `PersistedProseRecord` extension (`SCANNER_SCHEMA_VERSION` bump):**
   - `PersistedProseRecord` (`src/adapters/body-scan-idb.ts`, over shared `IdbConnection`) adds two `Uint16Array` typed arrays alongside `termTable`, `termOffsets`, `packedPostings`, and `blockSpans`:
     - `readonly sentenceWords: Uint16Array` (`2` bytes per sentence; ~`120` bytes for a `60`-sentence note).
     - `readonly paragraphSentenceCounts: Uint16Array` (`2` bytes per paragraph; ~`30` bytes for a `15`-paragraph note).
   - `ExtractedNoteProse.proseDigest` (`xxhash64`) folds `sentenceWords` and `paragraphSentenceCounts` alongside `termTable`/`packedPostings` so punctuating or splitting a sentence without changing unique words (e.g. turning one `30`-word sentence into two `15`-word sentences, or splitting one paragraph into two) updates `proseDigest` and bumps `proseRevision` cleanly!
   - `ProseIndex` adds `pathByDocId: Map<number, string>` (maintained in $O(1)$ across `upsertExtracted`, `delete`, `rename`, and `vacuum`) and `getHierarchy(path): PackedProseHierarchy | undefined` so `ProseScanPlane` serves both `search(...)`, `prose.*`, and `mentions` from one unified Plane-2 store with zero duplicate text scans.

### 4.2 Static Pass-1 `usesProseStats` & `usesMentions` Selective Hydration & Invalidation

To guarantee that vaults and templates not using `search(...)`, `prose.*`, or `mentions` pay **zero** startup hydration cost and **zero** reactive refresh cost on prose keystrokes (mirroring `usesFileNnOrder` in [`Tree Order.md`](./Tree%20Order.md) §4.3):

1. **Static Pass-1 capability flags:**
   - `ExecutionPlan` (`src/core/search/execution-plan.ts`), `ParsedRhizomeTemplate` (`src/core/templates/`), inline `` `◊ ...` `` AST analysis, and `CodeblockExportSummary` (`ExportGraph` `ProducerCodeblock`) track:
     - `usesProse`: `true` iff any query, template expression, partial/layout, or whole-note inspection (`{{ note | json }}`) references `search(...)`, `prose` / `prose.*`, or `mentions`.
     - `usesMentions`: `true` iff any query or template expression references `mentions` (or `{{ note | json }}`), signaling that **both** `ProseScanPlane.ensureReady()` **and** `BacklinkIndex` + target `basename`/`aliases` surface catalog are required, and folding `mentions` into `ActiveQueryRoster`'s `VaultQueryMatch` payload hash (`hashVaultQueryMatch` adds optional `includeProse?: boolean` and `includeMentions?: boolean` flags so non-prose queries never hash or project `prose`/`mentions`!).
2. **Targeted reactive wakeups (`VaultIndexCoordinator`, `ActiveQueryRoster`, `InlineHostResolver`, `ExportValueCache`):**
   - **Cold boot:** `'prose_index_cache'` is **not** read during `onload()` unless a mounted codeblock, active `` `◊` `` span, or demanded `{% export %}` producer has `usesProse === true`.
   - **Live prose edits (`ProseScanPlane` `onProseChanged` after `1000 ms` idle debounce):** Wakes **only** `ActiveQueryRoster` entries, `InlineHostResolver` host notes, and `ExportValueCache` producers where `usesProse === true`. Mounted task dashboards, frontmatter tables, and `file.nnOrder` TOCs stay completely idle while the author drafts prose.
   - **Target rename / `aliases` frontmatter change / `BacklinkIndex` link change:** Wakes `usesMentions === true` subscribers (and evicts affected `MentionIndex` cache entries) even when prose bodies did not change, so adding `aliases: ["Strider"]` to `Aragorn.md` or linking `[[Aragorn]]` in `Chapter 1.md` updates open `mentions` views immediately!

---

## 5. `rhizome-sample` Walkthrough, Concept Cards, & `CompletionRegistry`

### 5.1 Plain-Language `rhizome-sample` Explain Integration

All user-facing prose in `rhizome-sample` adheres strictly to `.kilo/skill/user-documentation/SKILL.md` anti-jargon rules (never mentioning `ProseScanPlane`, `PackedProseHierarchy`, `Uint16Array`, `MentionIndex`, `MentionRef`, `4VL`, or `VACUOUS`):

1. **`Query <name>` (`How Notes Match`):**
   - `prose.words`, `prose.sentences`, `prose.paragraphs`: Described in plain writing terms (e.g., `` `prose.words >= 1000` checks that the note body has at least `1,000` prose words (excluding frontmatter, code blocks, comments, math, and embeds) ``; `` `(prose.words / prose.sentences) > 25` checks that average sentence length exceeds `25` words, skipping notes with `0` sentences ``; `` `prose.sentenceWords > 40` checks that at least one sentence in the note exceeds `40` words ``).
   - `mentions -> ...` / `mentions <- ...` / `mentions { ... }`: Explicitly explains direction and backlink exclusion (e.g., `` `mentions <- this` finds searchable vault notes whose body text mentions the current note's file name or `aliases` as whole words and that do **not** already link to or embed the current note ``; `` `mentions -> this` finds searchable vault notes whose file name or `aliases` appear unlinked inside the current note ``).
   - **`Things to Check` notice on unindexable host surfaces (`mentions <- this`):** If a query runs `mentions <- this` on a host note whose `file.basename` and `aliases` all reduce to `0` searchable content words (e.g. a note titled `"1984"` or `"It"` with no multi-word alias), emits a non-blocking `Things to Check` notice explaining that pure numbers, single letters, and common short filler words are skipped by unlinked mention matching to avoid vault-wide false matches, and suggesting adding a descriptive multi-word alias if appropriate.
2. **`Template Walkthrough` (`Steps`):**
   - Explains `prose.sentenceWords` and `prose.paragraphSentences` pipelines in plain prose-analytics terms (sentence-length distributions, paragraph cadence, running word totals).
   - Explains `note.mentions` projections as listing unlinked note paths `{ path }` mentioning `note`.
3. **`Concepts Reference` (`EXPLAIN_CONCEPT_ORDER` additions):**
   - **`prose-hierarchy` → `Note Word, Sentence & Paragraph Counts (prose.*)`** (triggered when query or template AST touches `prose.*`):
     - **Body prose only**: Counts words, sentences, and paragraphs in visible note prose—automatically skipping YAML frontmatter, fenced and indented code blocks, `rhizome` blocks, comments (including inline properties), math, link URLs, media embeds, and rendered icons/sparklines.
     - **Three-level hierarchy (`note → paragraphs → sentences → words`)**: `prose.words`, `prose.sentences`, and `prose.paragraphs` give whole-note totals; `prose.sentenceWords` lists the word count of each sentence in order (for `| max` or `> 35` long-sentence checks); and `prose.paragraphSentences` gives `{ words, sentences, sentenceWords }` per paragraph or list item for pacing analysis.
     - **Locale-aware words & sentences**: Uses `@language` word and sentence boundaries (treating contractions like `"don't"` as `1` word), matching Rhizome's `| words` and `| sentences` filters.
   - **`unlinked-mentions` → `Unlinked Note Mentions (mentions)`** (triggered when query or template AST touches `mentions`):
     - **Notes that might need a link**: Matches whole-word occurrences (case-insensitive, within a single paragraph, heading, or list item) of a note's `file.basename` or frontmatter `aliases`, and **excludes** notes that already link to or embed that target note (as well as the note itself).
     - **Direction (`<-` vs. `->`)**: `mentions <- this` (and `this.mentions`) finds other notes that mention the current note without linking to it; `mentions -> this` finds vault notes mentioned inside the current note that the current note has not linked to yet.
     - **Noise filtering & no line locations**: Pure numbers, single-letter names, and standalone common filler words (`"it"`, `"us"`, `"the"`) are ignored so everyday prose does not flood mentions; results list candidate `{ path }` notes without line offsets.

### 5.2 Stage `5.6` `@core` `CompletionRegistry` & Quick-Fix Parity

1. **`CompletionRegistry` (`Chunk 5.6b`):**
   - Registers `prose.words`, `prose.sentences`, `prose.paragraphs`, `prose.sentenceWords`, and (in Template dot-paths) `prose.paragraphSentences` + its subfields (`words`, `sentences`, `sentenceWords`), plus `mentions` (`mentions.path`, `mentions ->`, `mentions <-`).
2. **1-Click `@codemirror/lint` quick-fix (`Chunk 5.6a`):**
   - Attaches `Diagnostic.actions` rewrites for `file.words` / `file.wordCount` $\to$ **`Replace with 'prose.words'`**, `file.sentences` $\to$ **`Replace with 'prose.sentences'`**, and `file.paragraphs` $\to$ **`Replace with 'prose.paragraphs'`**.

---

## 6. Conformance Properties & Live-Obsidian BDD Verification

### 6.1 Unit & `fast-check` Property Invariants (`tests/properties/prose-mentions.property.ts`)

1. **`PM-P1` — Hierarchical Conservation Law:** For any generated Markdown document (mixing frontmatter, inline properties, code fences, WikiLinks `[[path|alias]]`, embeds `![[img.png]]`, math, headings, lists, and multi-sentence paragraphs), `prose.words === sum(prose.sentenceWords) === sum(p.words)`, `prose.sentences === prose.sentenceWords.length === sum(p.sentences)`, `prose.paragraphs === prose.paragraphSentences.length`, and `flatMap(prose.paragraphSentences, p => p.sentenceWords)` equals `prose.sentenceWords`.
2. **`PM-P2` — Zero Plane-1 Structural Churn:** Mutating ordinary prose words, sentence punctuation, or paragraph breaks without altering inline properties or tasks leaves `digestBodyScanResult(scanNoteBody(text))`, `structuralBodyRev`, and `NormalizedDocument.coreDigest` invariant while updating `ExtractedNoteProse.proseDigest`.
3. **`PM-P3` — Mention Disjointness & Self-Exclusion:** For every `QueryEligibleNote` $T$ in any vault state, `mentions(T) ∩ backlinks(T) === ∅` and `T.file.path ∉ mentions(T)`. Adding a resolved `[[T]]` or `[[T|any label]]` link from $S$ to $T$ removes $S$ from `mentions(T)` immediately; removing that link while $S$'s prose still names $T$ restores $S$ to `mentions(T)`.
4. **`PM-P4` — Outgoing/Incoming Graph Dualism:** Across any generated vault graph, `S ∈ (mentions <- T)` if and only if `T ∈ (mentions -> S)`, and `MentionIndex.getOutgoingMentionsFromSource(S)` equals `{ T | S ∈ MentionIndex.getMentionsForTarget(T) }` bit-for-bit.
5. **`PM-P5` — Incremental vs. Full-Rebuild Equivalence:** Across random sequences of `create`, `modify` (debounced prose flush), `delete`, `rename`, `aliases` frontmatter edits, link additions/removals, and `excludedFolders` changes, `proseIndex` hierarchy digests and `mentionIndex.digest()` match a fresh `rebuildIndex()` pass identically (enforced in `Chunk 6.1` Soak Oracle 3).

### 6.2 Live-Obsidian BDD Scenarios (`tests/obsidian/features/prose-and-mentions.feature`)

1. Multi-scene pacing & long-sentence dashboard in `Test/`: verifying `prose.words`, `(prose.words / prose.sentences)`, `prose.sentenceWords | max`, and `prose.paragraphSentences` across headings, inline properties (`%%.mood:: tense%%` adding `0` words), piped WikiLinks (`[[Folder/Target|Alias]]` counting only `Alias`), and live typing reactivity after `devFlushAndSettle()`, while confirming task-only codeblocks do not re-render on prose edits.
2. Unlinked mentions workflow in `Test/`: verifying case-insensitive `file.basename` and `aliases` matching across `mentions <- this` (incoming mentions) and `mentions -> this` (notes mentioned in draft needing links), automatic removal from `mentions` the instant a `[[WikiLink]]` is added, live update when a target note is renamed or gains a frontmatter alias, and `rhizome-sample` `Concepts Reference` + `Things to Check` callouts.

---

## 7. Decision Records

### `I001` — Hierarchical Prose Counts Without External NLP Dependencies & Plane-2 Placement

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How and where should Rhizome index per-note<br/>word, sentence, and paragraph hierarchy counts?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Bundle compromise / compromise/one NLP<br/>or store counts on Plane-1 NormalizedDocument"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Flat scalar counts only (words, sentences, paragraphs)<br/>on Plane-2 ProseScanPlane"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Zero-dep Intl.Segmenter over maskMarkdownNoteForProse +<br/>Uint16Array hierarchy on Plane-2 ProseScanPlane (prose.*)"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Off-the-shelf English sentence<br/>abbreviation heuristics"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Adds 42–275 KB + sub-deps to main.js, splits contractions<br/>into 2 words (diverging from | words), and fails on CJK"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Storing prose counts on Plane-1 bodyDigest churns<br/>NormalizedDocumentCache on every prose keystroke"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Zero bundle bytes via native Intl.Segmenter and<br/>zero Plane-1 keystroke churn on 1000 ms debounce"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Flat totals lose sentence-length distribution (max / >35)<br/>and per-paragraph sentence cadence"]

  P003 pro003@-- "+" --> P007
  P003 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Two Uint16Arrays (~150 B/note) preserve full<br/>note -> paragraph -> sentence -> word hierarchy"]
  P003 pro005@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Closed-world prose.* keeps .words user goals<br/>collision-free (prose.words >= .words)"]
  P003 con004@-. "-" .-> P011["(Rev 1.0 - cost)<br/>Requires lazy ProseScanPlane hydration and Pass-1<br/>usesProse selective invalidation gating"]

  P007 thus001@---> C001("(Rev 1.0)<br/>Zero runtime NLP dependencies; maskInlineConstructsAndLinks masks [[target| and ![[embed]]")
  P009 thus002@---> C002("(Rev 1.0)<br/>PersistedProseRecord stores sentenceWords & paragraphSentenceCounts Uint16Arrays in prose_index_cache")
  P010 thus003@---> C003("(Rev 1.0)<br/>VaultQueryMatch.prose exposes words, sentences, paragraphs, sentenceWords, and paragraphSentences; Pass 1 hints file.words -> prose.words")
  P011 thus004@---> C004("(Rev 1.0)<br/>Static usesProse gates cold-boot IDB hydration and 1000 ms debounced reactive wakeups")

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
  class P004,P005,P006,P007,P008,P009,P010,P011 argument
  class C001,C002,C003,C004 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
```

### `I002` — Location-Free Unlinked `mentions` Architecture Over `ProseIndex` & `BacklinkIndex`

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should Rhizome index and expose unlinked<br/>basename/alias mentions across the vault?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Dedicated substring/Aho-Corasick body scanner<br/>persisting per-occurrence line/offset spans"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Merge tentative mentions directly into<br/>synchronous BacklinkIndex"])
  I002 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Separate lazy MentionIndex joining ProseIndex<br/>phrase postings with BacklinkSnapshot subtraction (no locations)"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Matches pure numeric titles ('1984') and<br/>provides exact line/column origins"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Duplicates vault body scanning and bloats IDB<br/>with O(occurrences) span tables"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Every note rename or alias edit forces a<br/>full-vault raw text rescan"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Single graph structure for linked<br/>and unlinked incoming references"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Forces synchronous backlinks queries to await<br/>async IDB prose hydration and prose-edit churn"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Zero extra IDB store and O(1) note renames/alias<br/>edits via ProseIndex radix-trie phrase intersection"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Set subtraction against BacklinkSnapshot + stopword<br/>guard yields clean { path } link candidates"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Term-table inverse lookup runs outgoing mentions -> this<br/>in O(|source terms|) (< 0.5 ms) without scanning 20k titles"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Skips pure-number, 1-char, and stopword-only<br/>surfaces (surfaced in Things to Check on host)"]

  P009 thus001@---> C001("(Rev 1.0)<br/>BacklinkIndex stays purely synchronous over MetadataCache.resolvedLinks")
  P010 thus002@---> C002("(Rev 1.0)<br/>MentionRef carries { path } only (zero locations/counts) and supports mentions <- / -> graph traversal")
  P012 thus003@---> C003("(Rev 1.0)<br/>Surfaces with 0 indexed content tokens match 0 notes and emit a Things to Check notice on mentions <- this")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
