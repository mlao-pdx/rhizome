// Pure Markdown parser, validator, and stamper for .release-notes.md, CHANGELOG.md, and README.md.
// Uses only Node.js built-ins / ECMAScript intrinsics (zero third-party dependencies).

const STRICT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RELEASE_CHORE_RE = /^chore\(release\):/i;
const BREAKING_SUBJECT_RE = /^[a-z]+(?:\([^)]*\))?!:/;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s+/m;
const FEAT_SUBJECT_RE = /^feat(?:\([^)]*\))?:/;
const FIX_SUBJECT_RE = /^fix(?:\([^)]*\))?:/;
const PERF_SUBJECT_RE = /^perf(?:\([^)]*\))?:/;
const BACKTICK_OPEN_FENCE_RE = /^(`{3,})([^`]*)$/;
const TILDE_OPEN_FENCE_RE = /^(~{3,})(.*)$/;

export const README_SUMMARY_START_MARKER = '<!-- release-summary:start -->';
export const README_SUMMARY_END_MARKER = '<!-- release-summary:end -->';
export const DEFAULT_CHANGELOG_PREAMBLE =
	'# Changelog\n\nAll notable changes to Rhizome are documented in this file.';

export const ALLOWED_RELEASE_SECTIONS = /** @type {const} */ (
	Object.freeze(['Breaking changes', 'Features', 'Fixes', 'Performance improvements'])
);

// Updates CommonMark fenced-code-block state for a trimmed line (`null` when outside a fence).
function updateFenceState(trimmedLine, activeFence) {
	if (activeFence === null) {
		const openMatch =
			BACKTICK_OPEN_FENCE_RE.exec(trimmedLine) ?? TILDE_OPEN_FENCE_RE.exec(trimmedLine);
		return openMatch ? { char: openMatch[1][0], length: openMatch[1].length } : null;
	}
	if (
		trimmedLine.length >= activeFence.length &&
		[...trimmedLine].every((ch) => ch === activeFence.char)
	) {
		return null;
	}
	return activeFence;
}

// Parses a strict `x.y.z` SemVer string (no `v` prefix or pre-release/build suffixes).
export function parseSemver(version) {
	if (typeof version !== 'string') {
		return null;
	}
	const match = STRICT_SEMVER_RE.exec(version.trim());
	if (!match) {
		return null;
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		raw: `${match[1]}.${match[2]}.${match[3]}`,
	};
}

// Compares two strict `x.y.z` SemVer strings (`< 0` if `a < b`, `0` if equal, `> 0` if `a > b`).
export function compareSemver(a, b) {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (!pa || !pb) {
		throw new Error(`Cannot compare invalid SemVer strings: "${a}" vs "${b}".`);
	}
	if (pa.major !== pb.major) {
		return pa.major - pb.major;
	}
	if (pa.minor !== pb.minor) {
		return pa.minor - pb.minor;
	}
	return pa.patch - pb.patch;
}

// Classifies a commit for SemVer bumping and 4-category release-note grouping.
export function classifyCommit(commit) {
	const subject = (commit.subject ?? '').trim();
	const body = commit.body ?? '';

	if (RELEASE_CHORE_RE.test(subject)) {
		return 'release-chore';
	}
	if (BREAKING_SUBJECT_RE.test(subject) || BREAKING_FOOTER_RE.test(body)) {
		return 'breaking';
	}
	if (FEAT_SUBJECT_RE.test(subject)) {
		return 'feat';
	}
	if (FIX_SUBJECT_RE.test(subject)) {
		return 'fix';
	}
	if (PERF_SUBJECT_RE.test(subject)) {
		return 'perf';
	}
	return 'other';
}

function normalizeSummaryParagraph(rawBlock) {
	const trimmed = rawBlock.trim();
	if (!trimmed) {
		throw new Error(
			'Release notes draft must start with a single opening summary paragraph before any ### section.',
		);
	}
	if (/\n\s*\n/.test(trimmed)) {
		throw new Error(
			'Opening summary in .release-notes.md must be a single paragraph (no blank-line splits).',
		);
	}
	for (const rawLine of trimmed.split('\n')) {
		const line = rawLine.trim();
		if (/^(?:#{1,6}(?:\s|$)|[-*+]\s|\d+\.\s|>)/.test(line)) {
			throw new Error(
				'Opening summary in .release-notes.md must be plain prose (no headings, lists, or blockquotes).',
			);
		}
	}
	return trimmed
		.replace(/\s*\n\s*/g, ' ')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

// Validates and parses `.release-notes.md` into normalized summary + canonical sections.
export function parseReleaseNotesDraft(rawMarkdown) {
	if (typeof rawMarkdown !== 'string' || !rawMarkdown.trim()) {
		throw new Error('Release notes draft (.release-notes.md) is empty.');
	}

	const lines = rawMarkdown.replace(/\r\n/g, '\n').split('\n');
	/** @type {string[]} */
	const summaryLines = [];
	/** @type {Array<{ title: string; lines: string[] }>} */
	const rawSections = [];
	/** @type {Set<string>} */
	const seenTitles = new Set();
	/** @type {{ char: string; length: number } | null} */
	let activeFence = null;

	for (const line of lines) {
		const trimmed = line.trim();
		activeFence = updateFenceState(trimmed, activeFence);

		if (activeFence === null && /^#{1,6}(?:\s|$)/.test(trimmed)) {
			if (!trimmed.startsWith('### ')) {
				throw new Error(
					`Disallowed heading "${trimmed}" in .release-notes.md; only "### <Section>" headings are permitted.`,
				);
			}
			const title = trimmed.slice(4).trim();
			if (!ALLOWED_RELEASE_SECTIONS.includes(/** @type {any} */ (title))) {
				throw new Error(
					`Unknown release notes section "### ${title}". Allowed sections: ${ALLOWED_RELEASE_SECTIONS.join(', ')}.`,
				);
			}
			if (seenTitles.has(title)) {
				throw new Error(`Duplicate release notes section "### ${title}".`);
			}
			seenTitles.add(title);
			rawSections.push({ title, lines: [] });
			continue;
		}

		if (rawSections.length === 0) {
			summaryLines.push(line);
		} else {
			rawSections[rawSections.length - 1].lines.push(line);
		}
	}

	const summary = normalizeSummaryParagraph(summaryLines.join('\n'));
	const sections = rawSections
		.map((sec) => {
			const body = sec.lines.join('\n').trim();
			if (!body) {
				throw new Error(`Release notes section "### ${sec.title}" must not be empty.`);
			}
			return {
				title: /** @type {(typeof ALLOWED_RELEASE_SECTIONS)[number]} */ (sec.title),
				body,
			};
		})
		.sort(
			(a, b) =>
				ALLOWED_RELEASE_SECTIONS.indexOf(a.title) -
				ALLOWED_RELEASE_SECTIONS.indexOf(b.title),
		);

	return { summary, sections };
}

// Renders a parsed `.release-notes.md` draft in canonical section order.
export function renderReleaseNotesEntry(parsedDraft) {
	const summary = normalizeSummaryParagraph(parsedDraft.summary);
	const orderedSections = [...parsedDraft.sections].sort(
		(a, b) =>
			ALLOWED_RELEASE_SECTIONS.indexOf(a.title) - ALLOWED_RELEASE_SECTIONS.indexOf(b.title),
	);
	if (orderedSections.length === 0) {
		return summary;
	}
	const renderedSections = orderedSections.map((sec) => `### ${sec.title}\n\n${sec.body.trim()}`);
	return `${summary}\n\n${renderedSections.join('\n\n')}`;
}

// Formats the single-blockquote release highlight line used inside README.md's marker slot.
export function formatReadmeReleaseCallout(version, summary) {
	const parsedVer = parseSemver(version);
	if (!parsedVer) {
		throw new Error(`Invalid release version "${version}" — expected strict x.y.z SemVer.`);
	}
	const normalizedSummary = normalizeSummaryParagraph(summary);
	return `> **Latest release (${parsedVer.raw}):** ${normalizedSummary} See [CHANGELOG.md](CHANGELOG.md) for full details.`;
}

// Formats a single `## [<version>] - <isoDate>` CHANGELOG.md release block.
export function formatChangelogReleaseBlock(version, isoDate, parsedDraft) {
	const parsedVer = parseSemver(version);
	if (!parsedVer) {
		throw new Error(`Invalid release version "${version}" — expected strict x.y.z SemVer.`);
	}
	if (typeof isoDate !== 'string' || !ISO_DATE_RE.test(isoDate)) {
		throw new Error(`Invalid release date "${isoDate}" — expected YYYY-MM-DD.`);
	}
	return `## [${parsedVer.raw}] - ${isoDate}\n\n${renderReleaseNotesEntry(parsedDraft)}`;
}

// Groups commits into the four canonical release-note sections (shared by --notes-only fallback & --auto-notes).
export function collectCommitNoteSections(commits) {
	/** @type {Record<(typeof ALLOWED_RELEASE_SECTIONS)[number], string[]>} */
	const buckets = {
		'Breaking changes': [],
		Features: [],
		Fixes: [],
		'Performance improvements': [],
	};

	for (const commit of commits) {
		const kind = classifyCommit(commit);
		if (kind === 'release-chore' || kind === 'other') {
			continue;
		}
		const shortHash = commit.shortHash ?? (commit.hash ? commit.hash.slice(0, 7) : '');
		const line = shortHash ? `- ${commit.subject} (${shortHash})` : `- ${commit.subject}`;
		if (kind === 'breaking') {
			buckets['Breaking changes'].push(line);
		} else if (kind === 'feat') {
			buckets.Features.push(line);
		} else if (kind === 'fix') {
			buckets.Fixes.push(line);
		} else if (kind === 'perf') {
			buckets['Performance improvements'].push(line);
		}
	}

	return ALLOWED_RELEASE_SECTIONS.filter((title) => buckets[title].length > 0).map((title) => ({
		title,
		body: buckets[title].join('\n'),
	}));
}

// Builds a valid `.release-notes.md` Markdown draft from Conventional Commits for `--auto-notes`.
export function buildAutoReleaseNotesDraft(nextVersion, commits) {
	const parsedVer = parseSemver(nextVersion);
	if (!parsedVer) {
		throw new Error(`Invalid target version "${nextVersion}" — expected strict x.y.z SemVer.`);
	}
	const sections = collectCommitNoteSections(commits);
	const labels = sections.map((sec) => sec.title.toLowerCase());
	const summary =
		labels.length > 0
			? `Release ${parsedVer.raw} includes ${labels.join(', ')}.`
			: `Release ${parsedVer.raw} includes maintenance updates.`;
	return `${renderReleaseNotesEntry({ summary, sections })}\n`;
}

// Replaces the inner block between `<!-- release-summary:start -->` and `<!-- release-summary:end -->` in README.md.
export function updateReadmeReleaseSummary(readmeMarkdown, version, summary) {
	const callout = formatReadmeReleaseCallout(version, summary);
	const normalizedReadme = readmeMarkdown.replace(/\r\n/g, '\n');

	const startMatches = normalizedReadme.split(README_SUMMARY_START_MARKER).length - 1;
	const endMatches = normalizedReadme.split(README_SUMMARY_END_MARKER).length - 1;
	if (startMatches !== 1 || endMatches !== 1) {
		throw new Error(
			`README.md must contain exactly one "${README_SUMMARY_START_MARKER}" and one "${README_SUMMARY_END_MARKER}" marker.`,
		);
	}

	const startIdx = normalizedReadme.indexOf(README_SUMMARY_START_MARKER);
	const endIdx = normalizedReadme.indexOf(README_SUMMARY_END_MARKER);
	if (startIdx >= endIdx) {
		throw new Error(
			`README.md release-summary markers are out of order ("${README_SUMMARY_END_MARKER}" appears before "${README_SUMMARY_START_MARKER}").`,
		);
	}

	const before = normalizedReadme.slice(0, startIdx);
	const after = normalizedReadme.slice(endIdx + README_SUMMARY_END_MARKER.length);

	return `${before}${README_SUMMARY_START_MARKER}\n\n${callout}\n\n${README_SUMMARY_END_MARKER}${after}`;
}

// Prepends `## [<version>] - <isoDate>` above the latest release entry in CHANGELOG.md.
export function prependChangelogRelease(changelogMarkdown, version, isoDate, parsedDraft) {
	const parsedVer = parseSemver(version);
	if (!parsedVer) {
		throw new Error(`Invalid release version "${version}" — expected strict x.y.z SemVer.`);
	}
	const newBlock = formatChangelogReleaseBlock(parsedVer.raw, isoDate, parsedDraft);
	const normalized = changelogMarkdown.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');

	/** @type {{ char: string; length: number } | null} */
	let activeFence = null;
	let firstReleaseLineIdx = -1;

	for (let i = 0; i < lines.length; i += 1) {
		const trimmed = lines[i].trim();
		activeFence = updateFenceState(trimmed, activeFence);
		if (activeFence !== null) {
			continue;
		}
		const releaseMatch = /^## \[([^\]]+)\](?:\s|$)/.exec(trimmed);
		if (releaseMatch) {
			if (releaseMatch[1].trim() === parsedVer.raw) {
				throw new Error(
					`CHANGELOG.md already contains an entry for version "${parsedVer.raw}".`,
				);
			}
			if (firstReleaseLineIdx === -1) {
				firstReleaseLineIdx = i;
			}
		}
	}

	if (firstReleaseLineIdx === -1) {
		const preamble = normalized.trim() || DEFAULT_CHANGELOG_PREAMBLE;
		return `${preamble}\n\n${newBlock}\n`;
	}

	const preamble = lines.slice(0, firstReleaseLineIdx).join('\n').trimEnd();
	const rest = lines.slice(firstReleaseLineIdx).join('\n').trimEnd();
	return `${preamble ? `${preamble}\n\n` : ''}${newBlock}\n\n${rest}\n`;
}

// Extracts release notes from CHANGELOG.md for `(fromTag..toTag]` (`null` when 0 entries match).
export function extractChangelogNotes(changelogMarkdown, { fromTag = null, toTag }) {
	if (!parseSemver(toTag)) {
		return null;
	}
	if (fromTag !== null && !parseSemver(fromTag)) {
		return null;
	}

	const lines = changelogMarkdown.replace(/\r\n/g, '\n').split('\n');
	/** @type {Array<{ version: string; headingLine: string; bodyLines: string[] }>} */
	const entries = [];
	/** @type {{ char: string; length: number } | null} */
	let activeFence = null;

	for (const line of lines) {
		const trimmed = line.trim();
		activeFence = updateFenceState(trimmed, activeFence);

		if (activeFence === null) {
			const headerMatch = /^## \[([^\]]+)\](?:\s*-\s*\S.*)?$/.exec(trimmed);
			if (headerMatch) {
				entries.push({
					version: headerMatch[1].trim(),
					headingLine: trimmed,
					bodyLines: [],
				});
				continue;
			}
		}

		if (entries.length > 0) {
			entries[entries.length - 1].bodyLines.push(line);
		}
	}

	const matching = entries
		.filter((entry) => parseSemver(entry.version) !== null)
		.filter(
			(entry) =>
				(fromTag ? compareSemver(entry.version, fromTag) > 0 : true) &&
				compareSemver(entry.version, toTag) <= 0,
		)
		.sort((a, b) => compareSemver(b.version, a.version));

	if (matching.length === 0) {
		return null;
	}
	if (matching.length === 1) {
		return matching[0].bodyLines.join('\n').trim();
	}
	return matching
		.map((entry) => `${entry.headingLine}\n\n${entry.bodyLines.join('\n').trim()}`)
		.join('\n\n');
}
