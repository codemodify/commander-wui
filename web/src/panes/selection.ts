// The cursor and the selection over a pane's rows, by key, as the person
// moves through them. No DOM.

import type { Item } from "./entries.ts";

/** clamp keeps an index among count rows (0 when there are none). */
export function clamp(index: number, count: number): number {
	if (count <= 0) return 0;
	return Math.min(Math.max(index, 0), count - 1);
}

/** range is the keys of the rows from a to b, both included, in the rows' order, without the ".." row. */
export function range(rows: readonly Item[], a: number, b: number): string[] {
	const [low, high] = a <= b ? [a, b] : [b, a];
	const keys: string[] = [];
	for (let i = Math.max(0, low); i <= high && i < rows.length; i++) if (!rows[i].parent) keys.push(rows[i].key);
	return keys;
}

/** toggle adds key to the selection, or takes it out. */
export function toggle(selection: Set<string>, key: string): void {
	if (selection.has(key)) selection.delete(key);
	else selection.add(key);
}

/** selectAll is every row's key but the ".." row's. */
export function selectAll(rows: readonly Item[]): Set<string> {
	return new Set(rows.filter((row) => !row.parent).map((row) => row.key));
}

/** Present tells which keys are still there. */
export interface Present {
	has(key: string): boolean;
}

/** prune takes out of the selection the keys no entry has any more; it tells whether it took any. */
export function prune(selection: Set<string>, index: Present): boolean {
	let changed = false;
	for (const key of selection) {
		if (!index.has(key)) {
			selection.delete(key);
			changed = true;
		}
	}
	return changed;
}

/** inOrder is the selected keys in the rows' order. */
export function inOrder(rows: readonly Item[], selection: ReadonlySet<string>): string[] {
	if (selection.size === 0) return [];
	return rows.filter((row) => !row.parent && selection.has(row.key)).map((row) => row.key);
}

/**
 * follow keeps the cursor where it was as rows change: on its key while a
 * row has it, else on the row that took its place (the next of the rows
 * before that is still there, else the previous), else on the first.
 */
export function follow(cursor: string | null, before: readonly string[], index: Present): string | null {
	if (cursor === null || index.has(cursor)) return cursor;
	const at = before.indexOf(cursor);
	if (at >= 0) {
		for (let i = at + 1; i < before.length; i++) if (index.has(before[i])) return before[i];
		for (let i = at - 1; i >= 0; i--) if (index.has(before[i])) return before[i];
	}
	return null;
}

/** match is the first row, the ".." row aside, whose name starts with prefix, case aside; null when none does. */
export function match(rows: readonly Item[], prefix: string): string | null {
	const wanted = prefix.toLocaleLowerCase();
	if (!wanted) return null;
	for (const row of rows) if (!row.parent && row.lower.startsWith(wanted)) return row.key;
	return null;
}

/** TypeSearch gathers the keys typed in a row into a prefix, forgotten after a pause. */
export class TypeSearch {
	private typed = "";
	private last = 0;
	private pause: number;
	private now: () => number;

	constructor(pause = 700, now: () => number = Date.now) {
		this.pause = pause;
		this.now = now;
	}

	/** add takes a typed character and returns the prefix so far. */
	add(character: string): string {
		const now = this.now();
		if (now - this.last > this.pause) this.typed = "";
		this.last = now;
		this.typed += character;
		return this.typed;
	}
}
