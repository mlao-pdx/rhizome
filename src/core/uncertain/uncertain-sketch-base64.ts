export const UNCERTAIN_SKETCH_BYTE_LENGTH = 32;
export const UNCERTAIN_SKETCH_BASE64_LENGTH = 44;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_INV = (() => {
	const table = new Int16Array(128).fill(-1);
	for (let i = 0; i < BASE64_ALPHABET.length; i++) {
		table[BASE64_ALPHABET.charCodeAt(i)] = i;
	}
	return table;
})();

export function writeSketchBits(
	buf: Uint8Array,
	bitOffset: number,
	bitWidth: number,
	value: number,
): number {
	const clamped = Math.max(0, Math.min((1 << bitWidth) - 1, Math.round(value)));
	for (let b = 0; b < bitWidth; b++) {
		const bitPos = bitOffset + b;
		if (((clamped >>> b) & 1) !== 0) {
			buf[bitPos >>> 3]! |= 1 << (bitPos & 7);
		}
	}
	return bitOffset + bitWidth;
}

export function readSketchBits(buf: Uint8Array, bitOffset: number, bitWidth: number): number {
	let out = 0;
	for (let b = 0; b < bitWidth; b++) {
		const bitPos = bitOffset + b;
		if (((buf[bitPos >>> 3]! >>> (bitPos & 7)) & 1) !== 0) {
			out |= 1 << b;
		}
	}
	return out;
}

/**
 * Pure cross-platform encoder converting a `32`-byte buffer into a canonical `44`-char Base64 string.
 */
export function encodeBase64Bytes32(bytes: Uint8Array): string {
	if (bytes.byteLength !== UNCERTAIN_SKETCH_BYTE_LENGTH) {
		throw new Error(`Expected 32 bytes for uncertain sketch, got ${String(bytes.byteLength)}.`);
	}
	let out = '';
	for (let i = 0; i < 30; i += 3) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
		out +=
			BASE64_ALPHABET[(n >>> 18) & 63]! +
			BASE64_ALPHABET[(n >>> 12) & 63]! +
			BASE64_ALPHABET[(n >>> 6) & 63]! +
			BASE64_ALPHABET[n & 63]!;
	}
	const tail = (bytes[30]! << 8) | bytes[31]!;
	out +=
		BASE64_ALPHABET[(tail >>> 10) & 63]! +
		BASE64_ALPHABET[(tail >>> 4) & 63]! +
		BASE64_ALPHABET[(tail & 15) << 2]! +
		'=';
	return out;
}

/**
 * Pure cross-platform strict Base64 decoder accepting only canonical `44`-char `32`-byte encodings.
 */
export function decodeBase64Bytes32(b64: string): Uint8Array | null {
	if (typeof b64 !== 'string' || b64.length !== UNCERTAIN_SKETCH_BASE64_LENGTH) return null;
	if (b64[43] !== '=') return null;
	const out = new Uint8Array(UNCERTAIN_SKETCH_BYTE_LENGTH);
	let byteIdx = 0;
	for (let i = 0; i < 40; i += 4) {
		const c0 = b64.charCodeAt(i);
		const c1 = b64.charCodeAt(i + 1);
		const c2 = b64.charCodeAt(i + 2);
		const c3 = b64.charCodeAt(i + 3);
		if ((c0 | c1 | c2 | c3) >= 128) return null;
		const v0 = BASE64_INV[c0]!;
		const v1 = BASE64_INV[c1]!;
		const v2 = BASE64_INV[c2]!;
		const v3 = BASE64_INV[c3]!;
		if ((v0 | v1 | v2 | v3) < 0) return null;
		const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
		out[byteIdx++] = (n >>> 16) & 255;
		out[byteIdx++] = (n >>> 8) & 255;
		out[byteIdx++] = n & 255;
	}
	const t0 = b64.charCodeAt(40);
	const t1 = b64.charCodeAt(41);
	const t2 = b64.charCodeAt(42);
	if ((t0 | t1 | t2) >= 128) return null;
	const w0 = BASE64_INV[t0]!;
	const w1 = BASE64_INV[t1]!;
	const w2 = BASE64_INV[t2]!;
	if ((w0 | w1 | w2) < 0 || (w2 & 3) !== 0) return null;
	const tail = (w0 << 10) | (w1 << 4) | (w2 >>> 2);
	out[30] = (tail >>> 8) & 255;
	out[31] = tail & 255;
	return out;
}
