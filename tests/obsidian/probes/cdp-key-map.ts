/** Parameters passed to CDP `Input.dispatchKeyEvent`. */
export interface CdpKeyEventStep {
	readonly type: 'keyDown' | 'rawKeyDown' | 'keyUp';
	readonly modifiers: number;
	readonly key: string;
	readonly code: string;
	readonly windowsVirtualKeyCode: number;
	readonly nativeVirtualKeyCode: number;
	readonly text?: string | undefined;
	readonly unmodifiedText?: string | undefined;
}

/** CDP modifier bitmask constants per Chrome DevTools Protocol `Input.dispatchKeyEvent`. */
export const CDP_MODIFIERS = {
	None: 0,
	Alt: 1,
	Control: 2,
	Meta: 4,
	Shift: 8,
} as const;

interface KeyDescriptor {
	readonly key: string;
	readonly code: string;
	readonly keyCode: number;
	readonly shift?: boolean | undefined;
	readonly text?: string | undefined;
	readonly unmodifiedText?: string | undefined;
	readonly printable?: boolean | undefined;
}

type ModifierKeyName = 'Alt' | 'Control' | 'Meta' | 'Shift';

const MODIFIER_KEY_DESCRIPTORS: Readonly<
	Record<ModifierKeyName, { code: string; keyCode: number; bit: number }>
> = {
	Alt: { code: 'AltLeft', keyCode: 18, bit: CDP_MODIFIERS.Alt },
	Control: { code: 'ControlLeft', keyCode: 17, bit: CDP_MODIFIERS.Control },
	Meta: { code: 'MetaLeft', keyCode: 91, bit: CDP_MODIFIERS.Meta },
	Shift: { code: 'ShiftLeft', keyCode: 16, bit: CDP_MODIFIERS.Shift },
};

function nk(key: string, code: string, keyCode: number, text?: string): KeyDescriptor {
	return text !== undefined
		? { key, code, keyCode, text, unmodifiedText: text, printable: true }
		: { key, code, keyCode };
}

const NAMED_KEYS: Readonly<Record<string, KeyDescriptor>> = {
	Enter: nk('Enter', 'Enter', 13, '\r'),
	Escape: nk('Escape', 'Escape', 27),
	Esc: nk('Escape', 'Escape', 27),
	Tab: nk('Tab', 'Tab', 9),
	Backspace: nk('Backspace', 'Backspace', 8),
	Delete: nk('Delete', 'Delete', 46),
	ArrowLeft: nk('ArrowLeft', 'ArrowLeft', 37),
	ArrowUp: nk('ArrowUp', 'ArrowUp', 38),
	ArrowRight: nk('ArrowRight', 'ArrowRight', 39),
	ArrowDown: nk('ArrowDown', 'ArrowDown', 40),
	Home: nk('Home', 'Home', 36),
	End: nk('End', 'End', 35),
	PageUp: nk('PageUp', 'PageUp', 33),
	PageDown: nk('PageDown', 'PageDown', 34),
	Space: nk(' ', 'Space', 32, ' '),
};

const SHIFTED_DIGIT_SYMBOLS = ')!@#$%^&*(';

const PUNCTUATION_ROWS = [
	['Backquote', 192, '`', '~'],
	['Minus', 189, '-', '_'],
	['Equal', 187, '=', '+'],
	['BracketLeft', 219, '[', '{'],
	['BracketRight', 221, ']', '}'],
	['Backslash', 220, '\\', '|'],
	['Semicolon', 186, ';', ':'],
	['Quote', 222, "'", '"'],
	['Comma', 188, ',', '<'],
	['Period', 190, '.', '>'],
	['Slash', 191, '/', '?'],
] as const;

const PUNCTUATION_MAP = new Map<
	string,
	{ code: string; keyCode: number; base: string; shifted: string }
>();
for (const [code, keyCode, base, shifted] of PUNCTUATION_ROWS) {
	PUNCTUATION_MAP.set(base, { code, keyCode, base, shifted });
	PUNCTUATION_MAP.set(shifted, { code, keyCode, base, shifted });
}

/** Detects whether the current host/renderer platform uses macOS `Meta` for `Mod`. */
export function isMacPlatform(platformHint?: string): boolean {
	const raw =
		platformHint ??
		(typeof navigator !== 'undefined'
			? (navigator.userAgent ?? '')
			: typeof process !== 'undefined'
				? process.platform
				: '');
	return /mac|darwin|iphone|ipad|ipod/i.test(raw);
}

function makeKeyStep(
	type: CdpKeyEventStep['type'],
	modifiers: number,
	key: string,
	code: string,
	keyCode: number,
	text?: string,
	unmodifiedText?: string,
): CdpKeyEventStep {
	return {
		type,
		modifiers,
		key,
		code,
		windowsVirtualKeyCode: keyCode,
		nativeVirtualKeyCode: keyCode,
		...(text !== undefined ? { text } : {}),
		...(unmodifiedText !== undefined ? { unmodifiedText } : {}),
	};
}

function describeCharacterKey(ch: string): KeyDescriptor {
	if (ch === '\n' || ch === '\r') return NAMED_KEYS.Enter!;
	if (ch === '\t') return NAMED_KEYS.Tab!;
	if (ch === ' ') return NAMED_KEYS.Space!;
	if (ch >= 'a' && ch <= 'z') {
		const upper = ch.toUpperCase();
		return {
			key: ch,
			code: `Key${upper}`,
			keyCode: upper.charCodeAt(0),
			text: ch,
			unmodifiedText: ch,
			printable: true,
		};
	}
	if (ch >= 'A' && ch <= 'Z') {
		return {
			key: ch,
			code: `Key${ch}`,
			keyCode: ch.charCodeAt(0),
			shift: true,
			text: ch,
			unmodifiedText: ch.toLowerCase(),
			printable: true,
		};
	}
	if (ch >= '0' && ch <= '9') {
		return {
			key: ch,
			code: `Digit${ch}`,
			keyCode: ch.charCodeAt(0),
			text: ch,
			unmodifiedText: ch,
			printable: true,
		};
	}
	const shiftedDigitIdx = SHIFTED_DIGIT_SYMBOLS.indexOf(ch);
	if (shiftedDigitIdx !== -1) {
		const d = String(shiftedDigitIdx);
		return {
			key: ch,
			code: `Digit${d}`,
			keyCode: d.charCodeAt(0),
			shift: true,
			text: ch,
			unmodifiedText: d,
			printable: true,
		};
	}
	const punct = PUNCTUATION_MAP.get(ch);
	if (punct !== undefined) {
		return {
			key: ch,
			code: punct.code,
			keyCode: punct.keyCode,
			shift: ch === punct.shifted,
			text: ch,
			unmodifiedText: punct.base,
			printable: true,
		};
	}
	return { key: ch, code: '', keyCode: 0, text: ch, unmodifiedText: ch, printable: true };
}

function normalizeModifierToken(token: string, mac: boolean): ModifierKeyName | null {
	const lower = token.trim().toLowerCase();
	if (lower === 'mod') return mac ? 'Meta' : 'Control';
	if (lower === 'meta' || lower === 'cmd' || lower === 'command') return 'Meta';
	if (lower === 'ctrl' || lower === 'control') return 'Control';
	if (lower === 'alt' || lower === 'option' || lower === 'opt') return 'Alt';
	if (lower === 'shift') return 'Shift';
	return null;
}

function splitChordTokens(chord: string): string[] {
	const trimmed = chord.trim();
	if (!trimmed) throw new Error('Key specification must be non-empty.');
	if (trimmed === '+') return ['+'];
	const rawParts = trimmed.split('+').filter((p) => p.length > 0);
	if (trimmed.endsWith('++')) rawParts.push('+');
	return rawParts;
}

/** Builds the CDP `Input.dispatchKeyEvent` sequence for typing a multi-character text string. */
export function buildTypeTextSteps(text: string): CdpKeyEventStep[] {
	const steps: CdpKeyEventStep[] = [];
	for (const ch of Array.from(text)) {
		const desc = describeCharacterKey(ch);
		const mods = desc.shift ? CDP_MODIFIERS.Shift : CDP_MODIFIERS.None;
		steps.push(
			makeKeyStep(
				desc.printable ? 'keyDown' : 'rawKeyDown',
				mods,
				desc.key,
				desc.code,
				desc.keyCode,
				desc.printable ? desc.text : undefined,
				desc.printable ? desc.unmodifiedText : undefined,
			),
		);
		steps.push(makeKeyStep('keyUp', mods, desc.key, desc.code, desc.keyCode));
	}
	return steps;
}

/** Builds the CDP `Input.dispatchKeyEvent` sequence for pressing a named key or modifier chord. */
export function buildPressKeySteps(
	chord: string,
	options?: { readonly isMac?: boolean | undefined },
): CdpKeyEventStep[] {
	const mac = options?.isMac ?? isMacPlatform();
	const tokens = splitChordTokens(chord);
	const heldModifiers: ModifierKeyName[] = [];

	for (let i = 0; i < tokens.length - 1; i++) {
		const mod = normalizeModifierToken(tokens[i]!, mac);
		if (!mod) throw new Error(`Unrecognized modifier "${tokens[i]}" in key chord "${chord}".`);
		if (!heldModifiers.includes(mod)) heldModifiers.push(mod);
	}

	const rawMain = tokens[tokens.length - 1]!;
	const namedMatch =
		NAMED_KEYS[rawMain] ??
		Object.entries(NAMED_KEYS).find(([k]) => k.toLowerCase() === rawMain.toLowerCase())?.[1];

	let desc: KeyDescriptor;
	if (namedMatch) {
		desc = namedMatch;
	} else if (Array.from(rawMain).length === 1) {
		const hasCmdMod = heldModifiers.some((m) => m === 'Meta' || m === 'Control' || m === 'Alt');
		const normChar =
			hasCmdMod && !heldModifiers.includes('Shift') && rawMain >= 'A' && rawMain <= 'Z'
				? rawMain.toLowerCase()
				: rawMain;
		desc = describeCharacterKey(normChar);
		if (desc.shift && !heldModifiers.includes('Shift')) heldModifiers.push('Shift');
	} else {
		throw new Error(`Unsupported key "${rawMain}" in key chord "${chord}".`);
	}

	const steps: CdpKeyEventStep[] = [];
	let mask = 0;
	for (const mod of heldModifiers) {
		const info = MODIFIER_KEY_DESCRIPTORS[mod];
		mask |= info.bit;
		steps.push(makeKeyStep('rawKeyDown', mask, mod, info.code, info.keyCode));
	}

	const hasNonShiftMod =
		(mask & (CDP_MODIFIERS.Alt | CDP_MODIFIERS.Control | CDP_MODIFIERS.Meta)) !== 0;
	const emitText = Boolean(desc.printable && !hasNonShiftMod && desc.text !== undefined);
	steps.push(
		makeKeyStep(
			emitText ? 'keyDown' : 'rawKeyDown',
			mask,
			desc.key,
			desc.code,
			desc.keyCode,
			emitText ? desc.text : undefined,
			emitText ? desc.unmodifiedText : undefined,
		),
	);
	steps.push(makeKeyStep('keyUp', mask, desc.key, desc.code, desc.keyCode));

	for (let i = heldModifiers.length - 1; i >= 0; i--) {
		const mod = heldModifiers[i]!;
		const info = MODIFIER_KEY_DESCRIPTORS[mod];
		mask &= ~info.bit;
		steps.push(makeKeyStep('keyUp', mask, mod, info.code, info.keyCode));
	}
	return steps;
}
