import { TASK_PRIORITY_RANK, type TaskPriority, type TaskStatus } from '../search/types';

const EMOJI_PRIORITY_RE = /(?:^|\s)(🔺|⏫|🔼|🔽|⏬)\uFE0F?$/;
const EMOJI_BANG_PRIORITY_RE = /(?:^|\s)(\[!\])$/;
const EMOJI_CREATED_RE = /(?:^|\s)➕\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_START_RE = /(?:^|\s)🛫\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_SCHEDULED_RE = /(?:^|\s)(?:⏳|⌛)\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_DUE_RE = /(?:^|\s)(?:📅|📆|🗓)\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_COMPLETION_RE = /(?:^|\s)✅\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_CANCELLED_RE = /(?:^|\s)❌\uFE0F? *(\d{4}-\d{2}-\d{2})$/;
const EMOJI_REPEAT_RE = /(?:^|\s)🔁\uFE0F? *([a-zA-Z0-9 !;]+)$/;
const EMOJI_ON_COMPLETION_RE = /(?:^|\s)🏁\uFE0F? *([^\s[\]()]+)$/;
const EMOJI_ID_RE = /(?:^|\s)🆔\uFE0F? *\^*([a-zA-Z0-9-_]+)$/;
const EMOJI_DEPENDS_ON_RE = /(?:^|\s)⛔\uFE0F? *(\^*[a-zA-Z0-9-_]+(?: *, *\^*[a-zA-Z0-9-_]+)*)$/;

const DV_PRIORITY_RE = /^(highest|critical|!|high|medium|normal|none|low|lowest)$/i;
const DV_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DV_REPEAT_RE = /^[a-zA-Z0-9 !;]+$/;
const DV_ID_RE = /^\^*[a-zA-Z0-9-_]+$/;
const DV_DEPENDS_ON_RE = /^\^*[a-zA-Z0-9-_]+(?: *, *\^*[a-zA-Z0-9-_]+)*$/;

export const PRIORITY_NUMBERS: Readonly<Record<TaskPriority, number>> = TASK_PRIORITY_RANK;

export interface SignifierState {
	priority: TaskPriority | null;
	created: string | null;
	legacyStart: string | null;
	legacyScheduled: string | null;
	due: string | null;
	legacyCompletion: string | null;
	legacyCancelled: string | null;
	recurrence: string | null;
	onCompletion: string | null;
	legacyId: string | null;
	dependsOn: string[] | null;
}

export function createEmptySignifierState(): SignifierState {
	return {
		priority: null,
		created: null,
		legacyStart: null,
		legacyScheduled: null,
		due: null,
		legacyCompletion: null,
		legacyCancelled: null,
		recurrence: null,
		onCompletion: null,
		legacyId: null,
		dependsOn: null,
	};
}

export function mapTaskStatusSymbol(symbol: string): TaskStatus {
	switch (symbol) {
		case ' ':
			return 'todo';
		case '/':
			return 'in_progress';
		case 'x':
		case 'X':
			return 'done';
		case '-':
			return 'cancelled';
		case '~':
		case 'Q':
			return 'non_task';
		case '?':
		case 'h':
		case 'H':
		case '!':
		default:
			return 'todo';
	}
}

function emojiToPriority(emoji: string): TaskPriority {
	switch (emoji) {
		case '🔺':
			return 'highest';
		case '⏫':
			return 'high';
		case '🔼':
			return 'medium';
		case '🔽':
			return 'low';
		case '⏬':
			return 'lowest';
		default:
			return 'normal';
	}
}

function parseDependsOnList(raw: string): string[] {
	const out: string[] = [];
	for (const part of raw.split(',')) {
		const cleaned = part.trim().replace(/^\^+/, '');
		if (cleaned.length > 0 && !out.includes(cleaned)) {
			out.push(cleaned);
		}
	}
	return out;
}

export function parseDataviewSignifier(
	lowerKey: string,
	val: string | null,
): { matched: true; apply: (state: SignifierState) => void } | { matched: false } {
	if (val === null) return { matched: false };
	switch (lowerKey) {
		case 'priority': {
			if (!DV_PRIORITY_RE.test(val)) return { matched: false };
			const norm = val.toLowerCase();
			const p: TaskPriority =
				norm === 'none'
					? 'normal'
					: norm === 'critical' || norm === '!'
						? 'highest'
						: (norm as TaskPriority);
			return {
				matched: true,
				apply: (s) => {
					if (s.priority === null) s.priority = p;
				},
			};
		}
		case 'created':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.created ??= val) }
				: { matched: false };
		case 'start':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.legacyStart ??= val) }
				: { matched: false };
		case 'scheduled':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.legacyScheduled ??= val) }
				: { matched: false };
		case 'due':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.due ??= val) }
				: { matched: false };
		case 'completion':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.legacyCompletion ??= val) }
				: { matched: false };
		case 'cancelled':
			return DV_DATE_RE.test(val)
				? { matched: true, apply: (s) => (s.legacyCancelled ??= val) }
				: { matched: false };
		case 'repeat':
			return DV_REPEAT_RE.test(val)
				? { matched: true, apply: (s) => (s.recurrence ??= val.trim()) }
				: { matched: false };
		case 'oncompletion':
			return val.length > 0
				? { matched: true, apply: (s) => (s.onCompletion ??= val.trim()) }
				: { matched: false };
		case 'id':
			return DV_ID_RE.test(val)
				? { matched: true, apply: (s) => (s.legacyId ??= val.replace(/^\^+/, '')) }
				: { matched: false };
		case 'dependson':
			return DV_DEPENDS_ON_RE.test(val)
				? {
						matched: true,
						apply: (s) => {
							if (s.dependsOn === null) {
								s.dependsOn = parseDependsOnList(val);
							}
						},
					}
				: { matched: false };
		default:
			return { matched: false };
	}
}

const EMOJI_SIGNIFIER_RULES: ReadonlyArray<{
	readonly re: RegExp;
	readonly onMatch: (state: SignifierState, captured: string) => void;
}> = [
	{
		re: EMOJI_PRIORITY_RE,
		onMatch: (state, c) => {
			if (state.priority === null) state.priority = emojiToPriority(c);
		},
	},
	{
		re: EMOJI_BANG_PRIORITY_RE,
		onMatch: (state) => {
			if (state.priority === null) state.priority = 'highest';
		},
	},
	{ re: EMOJI_CREATED_RE, onMatch: (state, c) => (state.created ??= c) },
	{ re: EMOJI_START_RE, onMatch: (state, c) => (state.legacyStart ??= c) },
	{ re: EMOJI_SCHEDULED_RE, onMatch: (state, c) => (state.legacyScheduled ??= c) },
	{ re: EMOJI_DUE_RE, onMatch: (state, c) => (state.due ??= c) },
	{ re: EMOJI_COMPLETION_RE, onMatch: (state, c) => (state.legacyCompletion ??= c) },
	{ re: EMOJI_CANCELLED_RE, onMatch: (state, c) => (state.legacyCancelled ??= c) },
	{ re: EMOJI_REPEAT_RE, onMatch: (state, c) => (state.recurrence ??= c.trim()) },
	{ re: EMOJI_ON_COMPLETION_RE, onMatch: (state, c) => (state.onCompletion ??= c.trim()) },
	{ re: EMOJI_ID_RE, onMatch: (state, c) => (state.legacyId ??= c.replace(/^\^+/, '')) },
	{
		re: EMOJI_DEPENDS_ON_RE,
		onMatch: (state, c) => {
			if (state.dependsOn === null) {
				state.dependsOn = parseDependsOnList(c);
			}
		},
	},
];

export function tryPeelEmojiSignifier(
	rawBody: string,
	maskedBody: string,
	state: SignifierState,
): { nextRaw: string; nextMasked: string } | null {
	for (const rule of EMOJI_SIGNIFIER_RULES) {
		const m = rule.re.exec(maskedBody);
		if (m && m[1] !== undefined) {
			const capOffset = maskedBody.lastIndexOf(m[1]);
			const rawCaptured =
				capOffset >= m.index ? rawBody.slice(capOffset, capOffset + m[1].length) : m[1];
			rule.onMatch(state, rawCaptured);
			const nextRaw = rawBody.slice(0, m.index).replace(/[ \t]+$/, '');
			return { nextRaw, nextMasked: maskedBody.slice(0, nextRaw.length) };
		}
	}
	return null;
}
