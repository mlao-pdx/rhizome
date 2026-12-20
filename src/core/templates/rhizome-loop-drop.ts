import { Drop } from 'liquidjs';

/**
 * Read-only loop metadata Drop bound to `@loop` inside `{% for %}` blocks.
 */
export class RhizomeLoopDrop extends Drop {
	private idx = 0;
	readonly #items: readonly unknown[];
	public readonly length: number;
	public readonly name: string;
	public readonly parentloop: RhizomeLoopDrop | undefined;

	public constructor(
		length: number,
		collectionName: string,
		variableName: string,
		parentloop?: RhizomeLoopDrop,
		items: readonly unknown[] = [],
	) {
		super();
		this.length = length;
		this.name = `${variableName}-${collectionName}`;
		this.parentloop = parentloop;
		this.#items = items;
	}

	public advanceLoopIndex(): void {
		this.idx++;
	}

	public prev(): unknown {
		const val = this.idx > 0 ? this.#items[this.idx - 1] : undefined;
		return val === undefined ? null : val;
	}

	public next(): unknown {
		const val = this.idx + 1 < this.#items.length ? this.#items[this.idx + 1] : undefined;
		return val === undefined ? null : val;
	}

	public index0(): number {
		return this.idx;
	}
	public index(): number {
		return this.idx + 1;
	}
	public first(): boolean {
		return this.idx === 0;
	}
	public last(): boolean {
		return this.idx === this.length - 1;
	}
	public rindex(): number {
		return this.length - this.idx;
	}
	public rindex0(): number {
		return this.length - this.idx - 1;
	}
	public override valueOf(): string {
		return JSON.stringify(this);
	}
}

export function toLoopArray(val: unknown): unknown[] {
	if (Array.isArray(val)) return val;
	if (val === null || val === undefined || val === false || val === '') return [];
	if (typeof val === 'object') {
		if (
			Symbol.iterator in val &&
			typeof (val as Iterable<unknown>)[Symbol.iterator] === 'function'
		) {
			return [...(val as Iterable<unknown>)];
		}
		if (!(val instanceof Drop)) {
			return Object.entries(val as Record<string, unknown>);
		}
	}
	return [];
}
