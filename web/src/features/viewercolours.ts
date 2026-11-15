// The quick viewer's syntax colours (the owner, 2026-11-14): commanderd
// lexes a view's text (Files.View, Files.Colours: goframework's
// codecs-text-syntax, from the states it keeps every 256 lines, so a window
// anywhere in a file of gigabytes costs a few hundred lines) and tells the
// kinds of its tokens; the page asks for them by blocks of bytes as rows
// show, keeps a bounded number, and draws each kind in its theme's colour
// (index.html's --syn-* variables, the class syn-<kind>). Nothing is lexed
// in the browser: the lexers are the daemon's alone, the same for the
// three UIs.

import { SyntaxKinds, type Colours } from "../commanderapi.ts";

/** block is how many bytes one Files.Colours call asks for: rows are coloured by the blocks they fall in. */
export const block = 32 << 10;
/** keptBlocks is how many blocks' spans are kept, the least used dropped first. */
export const keptBlocks = 256;
/** againAfter is how long a block coloured from a guessed state waits before it is asked again. */
export const againAfter = 400;
/** mostAgain is how many times one block is asked again while its state stays guessed. */
export const mostAgain = 30;

/** kindName is a kind's name ("keyword"), the class syn-<name> draws it. */
export function kindName(kind: number): string {
	return SyntaxKinds[kind] ?? "plain";
}

/** Fetch asks commanderd for a block's colours. */
export type Fetch = (offset: number, limit: number, signal: AbortSignal) => Promise<Colours>;

interface Block {
	/** spans are absolute: start, end, kind, … in order. */
	spans: number[];
	exact: boolean;
	again: number;
	used: number;
}

/**
 * Colouring is one view's colours: the blocks fetched, fetched once at a
 * time each, those from a guessed state fetched again a little later
 * (commanderd's checkpoints catching up); changed is told when a block
 * comes in, to paint again.
 */
export class Colouring {
	private readonly blocks = new Map<number, Block>();
	private readonly pending = new Set<number>();
	private readonly timers = new Set<number>();
	private readonly control = new AbortController();
	private uses = 0;
	private closed = false;

	private readonly fetch: Fetch;
	private readonly size: number;
	private readonly changed: () => void;

	constructor(fetch: Fetch, size: number, changed: () => void) {
		this.fetch = fetch;
		this.size = size;
		this.changed = changed;
	}

	/** close stops what is asked and forgets every block. */
	close(): void {
		this.closed = true;
		this.control.abort();
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		this.blocks.clear();
	}

	/**
	 * spans returns the spans over start..end, as far as their blocks are
	 * known (a block not known yet is asked for and paints when it comes).
	 */
	spans(start: number, end: number): number[] {
		const out: number[] = [];
		if (end <= start) return out;
		for (let index = Math.floor(start / block); index * block < end; index++) {
			const known = this.blocks.get(index);
			if (!known) {
				this.ask(index);
				continue;
			}
			known.used = ++this.uses;
			const spans = known.spans;
			for (let at = 0; at < spans.length; at += 3) {
				if (spans[at + 1]! <= start || spans[at]! >= end) continue;
				out.push(spans[at]!, spans[at + 1]!, spans[at + 2]!);
			}
		}
		return out;
	}

	private ask(index: number): void {
		if (this.closed || this.pending.has(index) || index * block >= this.size) return;
		this.pending.add(index);
		const offset = index * block;
		this.fetch(offset, block, this.control.signal).then((colours) => {
			this.pending.delete(index);
			if (this.closed) return;
			const before = this.blocks.get(index);
			const spans = absolute(colours.spans ?? [], offset);
			const kept: Block = { spans, exact: !!colours.exact, again: (before?.again ?? 0) + (colours.exact ? 0 : 1), used: ++this.uses };
			this.blocks.set(index, kept);
			this.trim();
			if (!kept.exact && kept.again < mostAgain) {
				const timer = setTimeout(() => {
					this.timers.delete(timer);
					if (this.blocks.get(index) === kept) this.ask(index);
				}, againAfter);
				this.timers.add(timer);
			}
			this.changed();
		}).catch(() => {
			this.pending.delete(index);
		});
	}

	/** trim drops the least used blocks past keptBlocks. */
	private trim(): void {
		if (this.blocks.size <= keptBlocks) return;
		const order = [...this.blocks.entries()].sort((a, b) => a[1].used - b[1].used);
		for (const [index] of order.slice(0, this.blocks.size - keptBlocks)) this.blocks.delete(index);
	}
}

/** absolute turns Files.Colours' triples (start from offset, length, kind) into start, end, kind. */
export function absolute(triples: readonly number[], offset: number): number[] {
	const out: number[] = [];
	for (let at = 0; at + 2 < triples.length; at += 3) {
		const start = offset + triples[at]!;
		out.push(start, start + triples[at + 1]!, triples[at + 2]!);
	}
	return out;
}

/** Piece is a run of a row's text drawn one way: its kind (0 plain) and whether the match covers it. */
export interface Piece {
	text: string;
	kind: number;
	marked: boolean;
}

/**
 * pieces cuts a row's parts (each from its starts' byte) into runs of one
 * kind and one marking: the kind of the span a part's first byte is in
 * (spans: start, end, kind, … in order), marked when its byte is in the
 * match.
 */
export function pieces(parts: readonly string[], starts: readonly number[], spans: readonly number[], match: readonly [number, number] | null): Piece[] {
	const out: Piece[] = [];
	let span = 0;
	parts.forEach((part, index) => {
		const offset = starts[index]!;
		while (span < spans.length && spans[span + 1]! <= offset) span += 3;
		const kind = span < spans.length && spans[span]! <= offset ? spans[span + 2]! : 0;
		const marked = !!match && offset >= match[0] && offset < match[1];
		const last = out[out.length - 1];
		if (last && last.kind === kind && last.marked === marked) last.text += part;
		else out.push({ text: part, kind, marked });
	});
	return out;
}

/** statusMode is the viewer's mode in its status line: "42% wrap", then the language and what is on ("json, coloured", "formatted"). */
export function statusMode(percent: number, mode: string, language: string, coloured: boolean, formatted: boolean): string {
	const parts = [`${percent}% ${mode}`];
	if (mode !== "hex") {
		if (language) parts.push(coloured ? `${language}, coloured` : language);
		if (formatted) parts.push("formatted");
	}
	return parts.join(" · ");
}
