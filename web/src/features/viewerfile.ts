// The quick viewer's file, as terminal-ui-widgets' Viewer reads one: a file
// of any size read a page at a time through Files.Read (offset, limit),
// a bounded number of pages kept; its lines counted in the background as
// far as the view goes (estimates until then); laid out wrapped, cut (the
// view scrolled sideways) or in hex; searched forward or backward, for
// text or a regular expression, ignoring case or not, in chunks, with its
// progress, stopped by an AbortSignal. No DOM here.

/** ReadAt reads limit bytes (limit > 0) of the file from offset. */
export type ReadAt = (offset: number, limit: number, signal?: AbortSignal) => Promise<Uint8Array>;

/** What bounds the viewer's memory: 64 pages of 64 KiB (4 MiB), the line index's marks, a search's chunk of 1 MiB. */
export const pageSize = 64 << 10;
export const pageCount = 64;
/** segment: a line longer than this shows in parts of at most this many bytes. */
export const segment = 8 << 10;
/** chunk is what a search or the line count reads at a time. */
export const chunk = 1 << 20;
export const tabWidth = 8;
const LF = 10;
const CR = 13;

/** Pages are the file's pages read last: a page is read whole on its first use, the one used longest ago makes room. */
export class Pages {
	private readonly kept = new Map<number, Promise<Uint8Array>>();
	private readonly read: ReadAt;
	readonly size: number;
	readonly pageSize: number;
	private readonly limit: number;

	constructor(read: ReadAt, size: number, size_ = pageSize, limit = pageCount) {
		this.read = read;
		this.size = size;
		this.pageSize = size_;
		this.limit = limit;
	}

	/** page is page index's bytes. */
	page(index: number): Promise<Uint8Array> {
		const kept = this.kept.get(index);
		if (kept) {
			this.kept.delete(index);
			this.kept.set(index, kept);
			return kept;
		}
		const start = index * this.pageSize;
		const length = Math.min(this.pageSize, this.size - start);
		const promise = length <= 0 ? Promise.resolve(new Uint8Array(0)) : this.read(start, length);
		const held = promise.catch((error: unknown) => {
			if (this.kept.get(index) === held) this.kept.delete(index);
			throw error;
		});
		this.kept.set(index, held);
		while (this.kept.size > this.limit) this.kept.delete(this.kept.keys().next().value!);
		return held;
	}

	/** slice is the bytes from from to to, within the file. */
	async slice(from: number, to: number): Promise<Uint8Array> {
		from = Math.max(0, from);
		to = Math.min(this.size, to);
		if (to <= from) return new Uint8Array(0);
		const first = Math.floor(from / this.pageSize);
		const last = Math.floor((to - 1) / this.pageSize);
		if (first === last) {
			const page = await this.page(first);
			const base = first * this.pageSize;
			return page.subarray(from - base, Math.min(to - base, page.length));
		}
		const out = new Uint8Array(to - from);
		let filled = 0;
		for (let index = first; index <= last; index++) {
			const page = await this.page(index);
			const base = index * this.pageSize;
			const a = Math.max(from, base);
			const b = Math.min(to, base + page.length);
			if (b > a) {
				out.set(page.subarray(a - base, b - base), a - from);
				filled = b - from;
			}
		}
		return out.subarray(0, filled);
	}

	/** byteAt is the byte at offset; -1 outside the file. */
	async byteAt(offset: number): Promise<number> {
		if (offset < 0 || offset >= this.size) return -1;
		const page = await this.page(Math.floor(offset / this.pageSize));
		return page[offset % this.pageSize] ?? -1;
	}

	/** indexByte is the offset of the first c from from to to; -1 when there is none. */
	async indexByte(from: number, to: number, c: number): Promise<number> {
		from = Math.max(0, from);
		to = Math.min(this.size, to);
		while (from < to) {
			const index = Math.floor(from / this.pageSize);
			const base = index * this.pageSize;
			const page = await this.page(index);
			const end = Math.min(to - base, page.length);
			if (end <= from - base) return -1;
			const found = page.subarray(0, end).indexOf(c, from - base);
			if (found >= 0) return base + found;
			from = base + end;
		}
		return -1;
	}

	/** lastIndexByte is the offset of the last c from from to to; -1 when there is none. */
	async lastIndexByte(from: number, to: number, c: number): Promise<number> {
		from = Math.max(0, from);
		to = Math.min(this.size, to);
		while (to > from) {
			const index = Math.floor((to - 1) / this.pageSize);
			const base = index * this.pageSize;
			const page = await this.page(index);
			const start = Math.max(from - base, 0);
			const end = Math.min(to - base, page.length);
			for (let at = end - 1; at >= start; at--) if (page[at] === c) return base + at;
			to = base;
		}
		return -1;
	}

	/** count is how many c there are from from to to. */
	async count(from: number, to: number, c: number): Promise<number> {
		from = Math.max(0, from);
		to = Math.min(this.size, to);
		let found = 0;
		while (from < to) {
			const index = Math.floor(from / this.pageSize);
			const base = index * this.pageSize;
			const page = await this.page(index);
			const end = Math.min(to - base, page.length);
			if (end <= from - base) break;
			found += countByte(page, from - base, end, c);
			from = base + end;
		}
		return found;
	}

	/** nth is the offset of the nth c from from (the first is 1); -1 when there are fewer. */
	async nth(from: number, n: number, c: number): Promise<number> {
		let at = from;
		while (n > 0 && at < this.size) {
			const found = await this.indexByte(at, this.size, c);
			if (found < 0) return -1;
			if (--n === 0) return found;
			at = found + 1;
		}
		return -1;
	}
}

function countByte(bytes: Uint8Array, from: number, to: number, c: number): number {
	let found = 0;
	for (let at = from; at < to; at++) if (bytes[at] === c) found++;
	return found;
}

/**
 * LineIndex counts a file's line feeds from its start, as far as asked:
 * for each block it keeps the line feeds before it. When the marks would
 * pass most, blocks double and half the marks go, so the index stays
 * bounded whatever the size.
 */
export class LineIndex {
	block: number;
	marks: number[] = [0];
	/** scanned is how far it counted; lines the line feeds before there; last the byte before there (-1 none). */
	scanned = 0;
	lines = 0;
	last = -1;

	private readonly most: number;

	constructor(block = pageSize, most = 1 << 15) {
		this.block = block;
		this.most = most;
	}

	/** add counts bytes read at scanned. */
	add(bytes: Uint8Array): void {
		let at = this.scanned;
		let index = 0;
		while (index < bytes.length) {
			const next = this.marks.length * this.block;
			const upto = Math.min(bytes.length, index + (next - at));
			this.lines += countByte(bytes, index, upto, LF);
			at += upto - index;
			index = upto;
			if (at === next) {
				this.marks.push(this.lines);
				if (this.marks.length > this.most) {
					this.block *= 2;
					this.marks = this.marks.filter((_, mark) => mark % 2 === 0);
				}
			}
		}
		if (bytes.length > 0) this.last = bytes[bytes.length - 1]!;
		this.scanned = at;
	}

	/** done tells whether it counted the whole file. */
	done(size: number): boolean {
		return this.scanned >= size;
	}

	/** base is where offset's block starts and the line feeds before it, once counted that far. */
	base(offset: number): { start: number; lines: number } | null {
		if (offset > this.scanned) return null;
		const mark = Math.min(Math.floor(offset / this.block), this.marks.length - 1);
		return { start: mark * this.block, lines: this.marks[mark]! };
	}

	/** lineBase is the block holding the nth line feed (the first is 1) and the line feeds before it, once counted. */
	lineBase(n: number): { start: number; lines: number } | null {
		if (n < 1 || n > this.lines) return null;
		let low = 0;
		let high = this.marks.length - 1;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (this.marks[middle]! < n) low = middle;
			else high = middle - 1;
		}
		return { start: low * this.block, lines: this.marks[low]! };
	}

	/** total is the file's lines, once counted whole: a last line with no line feed counts. */
	total(size: number): number {
		return this.lines + (size > 0 && this.last !== LF ? 1 : 0);
	}

	/** estimate is the file's lines guessed from what was counted. */
	estimate(size: number): number {
		if (this.done(size)) return this.total(size);
		if (this.scanned === 0) return 0;
		return Math.max(this.lines, Math.round((this.lines / this.scanned) * size));
	}
}

// --- text: rows of a line, wrapped or not --------------------------------------

/** Row is a row the view shows: its bytes from start to end, what it shows in parts (each from starts' offset), whether it starts a line. */
export interface Row {
	start: number;
	end: number;
	parts: string[];
	starts: number[];
	lineStart: boolean;
}

/** rowText is what a row shows. */
export function rowText(row: Row): string {
	return row.parts.join("");
}

/** wide tells whether a code point takes two columns (East Asian wide and full width, most emoji). */
export function wide(cp: number): boolean {
	return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd);
}

/** utf8 reads the code point at bytes[at]: it and its length; null for bytes that are not UTF-8 (one byte then shows as U+FFFD). */
export function utf8(bytes: Uint8Array, at: number): [number, number] | null {
	const b = bytes[at]!;
	if (b < 0x80) return [b, 1];
	let length: number, cp: number, low = 0x80, high = 0xbf;
	if (b >= 0xc2 && b <= 0xdf) [length, cp] = [2, b & 0x1f];
	else if (b >= 0xe0 && b <= 0xef) {
		[length, cp] = [3, b & 0x0f];
		if (b === 0xe0) low = 0xa0;
		if (b === 0xed) high = 0x9f;
	} else if (b >= 0xf0 && b <= 0xf4) {
		[length, cp] = [4, b & 0x07];
		if (b === 0xf0) low = 0x90;
		if (b === 0xf4) high = 0x8f;
	} else return null;
	if (at + length > bytes.length) return null;
	for (let next = 1; next < length; next++) {
		const c = bytes[at + next]!;
		if (c < (next === 1 ? low : 0x80) || c > (next === 1 ? high : 0xbf)) return null;
		cp = (cp << 6) | (c & 0x3f);
	}
	return [cp, length];
}

/**
 * layout lays a piece of a line out (its bytes, from base; a line feed
 * ends it): tabs expanded, control characters as ^X, bytes that are not
 * UTF-8 as U+FFFD, a carriage return before the line feed left out; in
 * rows of columns cells when columns > 0 (wrapped), else one row.
 */
export function layout(bytes: Uint8Array, base: number, columns: number, lineStart: boolean): Row[] {
	const rows: Row[] = [];
	let row: Row = { start: base, end: base, parts: [], starts: [], lineStart };
	let column = 0;
	let width = 0;
	const push = (text: string, cells: number, at: number) => {
		if (columns > 0 && width > 0 && width + cells > columns) {
			row.end = base + at;
			rows.push(row);
			row = { start: base + at, end: base + at, parts: [], starts: [], lineStart: false };
			width = 0;
		}
		row.parts.push(text);
		row.starts.push(base + at);
		width += cells;
		column += cells;
	};
	let at = 0;
	while (at < bytes.length) {
		const b = bytes[at]!;
		if (b === LF) {
			at++;
			break;
		}
		if (b === CR && (at + 1 === bytes.length || bytes[at + 1] === LF)) {
			at++;
			continue;
		}
		if (b === 9) {
			const cells = tabWidth - (column % tabWidth);
			push(" ".repeat(cells), cells, at);
			at++;
			continue;
		}
		if (b < 0x20 || b === 0x7f) {
			push("^" + String.fromCharCode(b ^ 0x40), 2, at);
			at++;
			continue;
		}
		const read = utf8(bytes, at);
		if (!read) {
			push("�", 1, at);
			at++;
			continue;
		}
		const [cp, length] = read;
		if (cp >= 0x80 && cp < 0xa0) push("�", 1, at);
		else if ((cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) {
			// a mark joins the character before it
			if (row.parts.length > 0) row.parts[row.parts.length - 1] += String.fromCodePoint(cp);
			else push(String.fromCodePoint(cp), 0, at);
		} else push(String.fromCodePoint(cp), wide(cp) ? 2 : 1, at);
		at += length;
	}
	row.end = base + at;
	rows.push(row);
	return rows;
}

// --- hex ------------------------------------------------------------------------

/** hexDigits is the digits an offset takes in a file of size bytes: 8 at least. */
export function hexDigits(size: number): number {
	let digits = 8;
	while (size > 16 ** digits && digits < 16) digits++;
	return digits;
}

/** hexOffset writes an offset in hex, digits wide. */
export function hexOffset(offset: number, digits: number): string {
	return offset.toString(16).padStart(digits, "0");
}

/**
 * hexRow is a row of hex mode, as terminal-ui-widgets' Viewer writes it:
 * the offset, the bytes in hex in groups of 8, their ASCII between bars
 * ("." for what is not printable):
 * 00000000  48 65 6c 6c 6f 2c 20 77  6f 72 6c 64 0a 00 01 ff │Hello, world....│
 */
export function hexRow(bytes: Uint8Array, offset: number, digits: number, perRow: number): { offset: string; hex: string; ascii: string } {
	let hex = "";
	let ascii = "";
	for (let index = 0; index < perRow; index++) {
		if (index > 0) hex += index % 8 === 0 ? "  " : " ";
		const b = bytes[index];
		if (b === undefined) {
			hex += "  ";
			continue;
		}
		hex += b.toString(16).padStart(2, "0");
		ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".";
	}
	return { offset: hexOffset(offset, digits), hex, ascii };
}

/** hexPerRow is the bytes a hex row shows in columns: 16, else 8, else 4. */
export function hexPerRow(columns: number, digits: number): number {
	for (const n of [16, 8]) if (digits + 2 + n * 3 + Math.floor((n - 1) / 8) + 1 + n + 2 <= columns) return n;
	return 4;
}

// --- search ---------------------------------------------------------------------

/** Search is what the viewer looks for: text, or a regular expression (JavaScript's), matched within lines; ignoring case or not. In hex mode, text of hex digits ("de ad be ef") is the bytes they write. */
export interface Search {
	text: string;
	regexp: boolean;
	ignoreCase: boolean;
	backward: boolean;
}

/** Matcher finds a search's matches in a buffer: as text (UTF-8) or as bytes (latin1, a byte a character). */
export interface Matcher {
	pattern: RegExp;
	bytes: boolean;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** matcher compiles a search; it throws on a regular expression it does not read. */
export function matcher(search: Search, hex: boolean): Matcher {
	const digits = search.text.trim();
	if (hex && !search.regexp && /^[0-9a-f]{2}(\s*[0-9a-f]{2})*$/i.test(digits)) {
		const bytes = digits.replace(/\s+/g, "").match(/../g)!.map((pair) => "\\x" + pair.toLowerCase());
		return { pattern: new RegExp(bytes.join(""), "g"), bytes: true };
	}
	const source = search.regexp ? search.text : escape(search.text);
	return { pattern: new RegExp(source, "gm" + (search.ignoreCase ? "i" : "")), bytes: false };
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** decode reads bytes as text for a search: latin1 for bytes, else UTF-8 (bytes that are not UTF-8 each a U+FFFD). */
export function decode(bytes: Uint8Array, asBytes: boolean): string {
	if (asBytes) {
		let out = "";
		for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode(...bytes.subarray(at, at + 8192));
		return out;
	}
	try {
		return strict.decode(bytes);
	} catch {
		let out = "";
		for (let at = 0; at < bytes.length;) {
			const read = utf8(bytes, at);
			out += read ? String.fromCodePoint(read[0]) : "�";
			at += read ? read[1] : 1;
		}
		return out;
	}
}

/** byteOffset is the byte of bytes where decode's text's character index starts. */
export function byteOffset(bytes: Uint8Array, index: number, asBytes: boolean): number {
	if (asBytes) return index;
	let units = 0;
	let at = 0;
	while (at < bytes.length && units < index) {
		const read = utf8(bytes, at);
		units += read && read[0] > 0xffff ? 2 : 1;
		at += read ? read[1] : 1;
	}
	return at;
}

/** matches are a buffer's non-empty matches' [start, end) in its bytes: the first, or the last when last. */
export function findIn(bytes: Uint8Array, found: Matcher, last: boolean): [number, number] | null {
	const text = decode(bytes, found.bytes);
	const pattern = found.pattern;
	pattern.lastIndex = 0;
	let hit: [number, number] | null = null;
	for (;;) {
		const match = pattern.exec(text);
		if (!match) break;
		if (match[0].length === 0) {
			pattern.lastIndex++;
			continue;
		}
		hit = [match.index, match.index + match[0].length];
		if (!last) break;
	}
	if (!hit) return null;
	const start = byteOffset(bytes, hit[0], found.bytes);
	return [start, start + byteOffset(bytes.subarray(start), hit[1] - hit[0], found.bytes)];
}

// --- the view ---------------------------------------------------------------------

/** Progress tells how far a long job went, 0 to 1. */
export type Progress = (done: number) => void;

/** stopped is the error a job stopped by its signal ends with. */
export class Stopped extends Error {
	constructor() {
		super("stopped");
	}
}

function check(signal?: AbortSignal): void {
	if (signal?.aborted) throw new Stopped();
}

/**
 * FileView is what the viewer shows of a file: where it is (top, a row's
 * first byte), how (wrap, hex, line numbers; its columns and rows), the
 * match found last; it moves, counts lines and searches.
 */
export class FileView {
	readonly pages: Pages;
	readonly index: LineIndex;
	wrap = true;
	hex = false;
	numbers = false;
	columns = 80;
	rows = 24;
	perRow = 16;
	top = 0;
	match: [number, number] | null = null;
	/** shown is what the view showed when last drawn (frame): its top, and where its last row ends; null when the layout changed since. */
	private shown: { top: number; bottom: number } | null = null;
	/** onCount is told when the line count moved on. */
	onCount: () => void = () => {};
	private counting: Promise<void> | null = null;
	private wantOffset = 0;
	private wantLines = 0;
	private countStop = new AbortController();

	private readonly read: ReadAt;
	readonly size: number;

	constructor(read: ReadAt, size: number, options: { pageSize?: number; pageCount?: number; segment?: number; chunk?: number; block?: number } = {}) {
		this.read = read;
		this.size = size;
		this.pages = new Pages(read, size, options.pageSize ?? pageSize, options.pageCount ?? pageCount);
		this.index = new LineIndex(options.block ?? options.pageSize ?? pageSize);
		this.segment = options.segment ?? segment;
		this.chunk = options.chunk ?? chunk;
	}

	readonly segment: number;
	readonly chunk: number;

	// --- pieces: a line, or a part of one longer than segment ---

	/** pieceStart is where the piece holding byte q starts. A piece ends after a line feed, or at a multiple of segment with no line feed in the segment before it. */
	async pieceStart(q: number): Promise<number> {
		const seg = this.segment;
		const k = Math.floor(q / seg) * seg;
		const lf = await this.pages.lastIndexByte(k, q, LF);
		if (lf >= 0) return lf + 1;
		if (k === 0) return 0;
		const before = await this.pages.lastIndexByte(k - seg, k, LF);
		return before < 0 ? k : before + 1;
	}

	/** pieceEnd is where the piece starting at s ends. */
	async pieceEnd(s: number): Promise<number> {
		const seg = this.segment;
		let from = s;
		let b = (Math.floor(s / seg) + 1) * seg;
		for (;;) {
			const lf = await this.pages.indexByte(from, Math.min(b, this.size), LF);
			if (lf >= 0) return lf + 1;
			if (b >= this.size) return this.size;
			if (b - seg >= s || (await this.pages.lastIndexByte(b - seg, s, LF)) < 0) return b;
			from = b;
			b += seg;
		}
	}

	/** piece is the rows of the piece starting at s. */
	async piece(s: number): Promise<Row[]> {
		const end = await this.pieceEnd(s);
		const bytes = await this.pages.slice(s, end);
		const lineStart = s === 0 || (await this.pages.byteAt(s - 1)) === LF;
		const rows = layout(bytes, s, this.wrap ? Math.max(this.columns, 1) : 0, lineStart);
		rows[rows.length - 1]!.end = end;
		return rows;
	}

	/** rowsFrom is up to n rows from the row starting at (or holding) top. */
	async rowsFrom(top: number, n: number): Promise<Row[]> {
		const out: Row[] = [];
		if (top >= this.size || n <= 0) return out;
		let s = await this.pieceStart(top);
		while (out.length < n && s < this.size) {
			const rows = await this.piece(s);
			for (const row of rows) if (row.end > top || row.start >= top) out.push(row);
			s = rows[rows.length - 1]!.end;
		}
		return out.slice(0, n);
	}

	/** rowsBefore is the n rows (fewer at the start) that end at or before at, in order. */
	async rowsBefore(at: number, n: number): Promise<Row[]> {
		const out: Row[] = [];
		let end = Math.min(at, this.size);
		while (out.length < n && end > 0) {
			const s = await this.pieceStart(end - 1);
			const rows = (await this.piece(s)).filter((row) => row.start < end);
			out.unshift(...rows);
			end = s;
		}
		return out.slice(Math.max(0, out.length - n));
	}

	/** rowStart is where the row holding offset starts, as the view lays it out now. */
	async rowStart(offset: number): Promise<number> {
		if (this.hex) return Math.floor(offset / this.perRow) * this.perRow;
		if (this.size === 0) return 0;
		offset = Math.max(0, Math.min(offset, this.size - 1));
		const rows = await this.piece(await this.pieceStart(offset));
		return (rows.find((row) => offset < row.end) ?? rows[rows.length - 1]!).start;
	}

	/** endTop is the top that shows the end at the bottom. */
	async endTop(): Promise<number> {
		if (this.hex) {
			const last = Math.floor(Math.max(this.size - 1, 0) / this.perRow) * this.perRow;
			return Math.max(last - (this.rows - 1) * this.perRow, 0);
		}
		const rows = await this.rowsBefore(this.size, this.rows);
		return rows[0]?.start ?? 0;
	}

	/** scroll moves the view n rows down (up when negative), never past the end. */
	async scroll(n: number): Promise<void> {
		if (n === 0) return;
		if (this.hex) {
			this.top = Math.max(0, Math.min(this.top + n * this.perRow, await this.endTop()));
			return;
		}
		if (n < 0) {
			const rows = await this.rowsBefore(this.top, -n);
			if (rows.length) this.top = rows[0]!.start;
			return;
		}
		const rows = await this.rowsFrom(this.top, n + this.rows);
		const step = Math.max(0, Math.min(n, rows.length - this.rows));
		if (step > 0) this.top = rows[step]!.start;
	}

	/** goToOffset shows the row holding offset at the top (or the end at the bottom, when it is that near). */
	async goToOffset(offset: number): Promise<void> {
		const top = await this.rowStart(Math.max(0, Math.min(offset, this.size)));
		this.top = Math.min(top, await this.endTop());
	}

	/** shows tells whether offset is in the view as last drawn (frame), at the top it has now. */
	shows(offset: number): boolean {
		const shown = this.shown;
		return !!shown && shown.top === this.top && offset >= shown.top && offset < shown.bottom;
	}

	/**
	 * reveal moves the view to show offset a third of the way down, unless
	 * the view shows it already (then it does not move), as goframework's
	 * Viewers (terminal-ui-widgets' and desktop-ui-widgets' reveal) show a
	 * search's match: the row holding offset with a third of the rows above
	 * it (fewer at the start), or the end at the bottom when that near it;
	 * in hex the same by rows of perRow bytes.
	 */
	async reveal(offset: number): Promise<void> {
		if (this.shows(offset)) return;
		const third = Math.floor(Math.max(this.rows, 1) / 3);
		if (this.hex) {
			const row = Math.floor(Math.max(offset, 0) / this.perRow) * this.perRow;
			this.top = Math.min(Math.max(row - third * this.perRow, 0), await this.endTop());
			return;
		}
		const row = await this.rowStart(offset);
		const above = await this.rowsBefore(row, third);
		this.top = Math.min(above[0]?.start ?? row, await this.endTop());
	}

	/**
	 * searchFrom is where a search starts, as goframework's Viewers start
	 * one: forward from the view's top, backward from its bottom (as last
	 * drawn); the next or previous (next) from the match when the view
	 * shows it, past its start forward.
	 */
	searchFrom(backward: boolean, next: boolean): number {
		let from = this.top;
		if (backward && this.shown && this.shown.top === this.top) from = this.shown.bottom;
		if (next && this.match && this.shows(this.match[0])) from = backward ? this.match[0] : this.match[0] + 1;
		return from;
	}

	/** goToPercent shows the row holding that share of the file. */
	async goToPercent(percent: number): Promise<void> {
		if (percent >= 100) {
			this.top = await this.endTop();
			return;
		}
		await this.goToOffset(Math.floor((Math.max(0, percent) / 100) * this.size));
	}

	/** lineOffset is where line n (the first is 1) starts: the last line's start past the end; it counts lines as far as needed. */
	async lineOffset(n: number, signal?: AbortSignal): Promise<number> {
		if (n <= 1) return 0;
		await this.count({ lines: n - 1 }, signal);
		const base = this.index.lineBase(n - 1);
		if (!base) {
			// fewer lines: the last one
			if (this.size === 0) return 0;
			const lastLF = await this.pages.lastIndexByte(0, this.size - 1, LF);
			return lastLF + 1;
		}
		const found = await this.pages.nth(base.start, n - 1 - base.lines, LF);
		return found < 0 ? 0 : Math.min(found + 1, this.size);
	}

	/** goToLine shows line n at the top. */
	async goToLine(n: number, signal?: AbortSignal): Promise<void> {
		const offset = await this.lineOffset(n, signal);
		if (this.hex) await this.goToOffset(offset);
		else this.top = Math.min(offset, await this.endTop());
	}

	/** lineAt is the line offset is on (the first is 1), exact once the count reached it, else an estimate. */
	async lineAt(offset: number): Promise<{ line: number; exact: boolean }> {
		const base = this.index.base(offset);
		if (base) return { line: base.lines + (await this.pages.count(base.start, offset, LF)) + 1, exact: true };
		const index = this.index;
		if (index.scanned === 0) return { line: Math.max(1, Math.round(offset / 64)), exact: false };
		return { line: Math.max(index.lines + 1, Math.round((index.lines / index.scanned) * offset) + 1), exact: false };
	}

	/** count counts the lines as far as offset, or until that many line feeds were found, or the end: one count runs in the background however many ask. Stopped when signal or stopCount stops it. */
	count(want: { offset?: number; lines?: number }, signal?: AbortSignal): Promise<void> {
		this.wantOffset = Math.max(this.wantOffset, Math.min(want.offset ?? 0, this.size));
		this.wantLines = Math.max(this.wantLines, want.lines ?? 0);
		const satisfied = () =>
			this.index.done(this.size) || (this.index.scanned >= Math.min(want.offset ?? 0, this.size) && this.index.lines >= (want.lines ?? 0));
		this.run();
		const generation = this.generation;
		return new Promise<void>((resolve, reject) => {
			const abort = () => {
				done();
				reject(new Stopped());
			};
			const done = () => {
				this.waiters.delete(settle);
				signal?.removeEventListener("abort", abort);
			};
			const settle = (): boolean => {
				if (generation !== this.generation) reject(new Stopped());
				else if (satisfied()) resolve();
				else if (this.failure) reject(this.failure);
				else if (!this.counting) reject(new Stopped());
				else return false;
				done();
				return true;
			};
			if (signal?.aborted) return reject(new Stopped());
			if (settle()) return;
			this.waiters.add(settle);
			signal?.addEventListener("abort", abort, { once: true });
		});
	}

	private readonly waiters = new Set<() => boolean>();
	private generation = 0;
	private failure: unknown = null;

	/** run starts the count when it is wanted and not running. */
	private run(): void {
		if (this.counting || !this.needsCount()) return;
		const stop = this.countStop.signal;
		this.failure = null;
		const tell = () => {
			for (const settle of [...this.waiters]) settle();
			this.onCount();
		};
		this.counting = (async () => {
			try {
				while (this.needsCount() && !stop.aborted) {
					const at = this.index.scanned;
					const bytes = await this.read(at, Math.min(this.chunk, this.size - at), stop);
					if (stop.aborted) break;
					if (bytes.length === 0) {
						this.index.scanned = this.size; // the file is shorter than it said
						break;
					}
					this.index.add(bytes);
					tell();
				}
			} catch (error) {
				if (!stop.aborted) this.failure = error;
			} finally {
				this.counting = null;
				// stopped while a newer count was asked for: that one goes on
				if (stop !== this.countStop.signal && !this.failure) this.run();
				tell();
			}
		})();
	}

	/** counting tells whether the lines are being counted, and how far (0 to 1). */
	countState(): { running: boolean; done: number } {
		return { running: !!this.counting, done: this.size ? this.index.scanned / this.size : 1 };
	}

	/** stopCount stops the count; the next count starts it again. */
	stopCount(): void {
		this.generation++;
		this.countStop.abort();
		this.countStop = new AbortController();
		this.wantOffset = Math.min(this.wantOffset, this.index.scanned);
		this.wantLines = Math.min(this.wantLines, this.index.lines);
		for (const settle of [...this.waiters]) settle();
	}

	private needsCount(): boolean {
		return !this.index.done(this.size) && (this.index.scanned < this.wantOffset || this.index.lines < this.wantLines);
	}

	// --- modes ---

	/** setHex shows the bytes in hex, or text, keeping the place. */
	async setHex(on: boolean): Promise<void> {
		if (on === this.hex) return;
		this.shown = null;
		const at = this.top;
		const back = this.textTop;
		this.hex = on;
		// back from hex where it went: the text's row as it was
		if (!on && back && back[1] === at) this.top = Math.min(back[0], await this.endTop());
		else await this.goToOffset(at);
		this.textTop = on ? [at, this.top] : null;
	}

	/** textTop is the text's top hex mode left, and the top hex mode went to. */
	private textTop: [number, number] | null = null;

	/** setWrap wraps lines, or cuts them, keeping the place. */
	async setWrap(on: boolean): Promise<void> {
		this.wrap = on;
		this.shown = null;
		if (!this.hex) this.top = await this.rowStart(this.top);
	}

	/** setLayout takes the area's size in cells; the place is kept. */
	async setLayout(columns: number, rows: number, perRow: number): Promise<void> {
		const changed = columns !== this.columns || perRow !== this.perRow;
		this.columns = Math.max(columns, 1);
		this.rows = Math.max(rows, 1);
		this.perRow = perRow;
		this.shown = null;
		if (changed) this.top = await this.rowStart(this.top);
	}

	// --- search ---

	/**
	 * find finds a search's next match: forward, the first that starts at
	 * from or after; backward, the last that ends at from or before. It
	 * reads chunks of whole lines, telling its progress; null when there
	 * is none; Stopped when signal stops it.
	 */
	async find(search: Search, from: number, signal?: AbortSignal, progress: Progress = () => {}): Promise<[number, number] | null> {
		const found = matcher(search, this.hex);
		const size = this.size;
		if (!search.backward) {
			let at = Math.max(0, from);
			while (at < size) {
				check(signal);
				let bytes = await this.read(at, Math.min(this.chunk, size - at), signal);
				check(signal);
				if (bytes.length === 0) break;
				if (at + bytes.length < size) {
					const lf = bytes.lastIndexOf(LF);
					if (lf >= 0) bytes = bytes.subarray(0, lf + 1);
				}
				const hit = findIn(bytes, found, false);
				if (hit) return [at + hit[0], at + hit[1]];
				at += bytes.length;
				progress((at - from) / Math.max(size - from, 1));
			}
			return null;
		}
		let end = Math.min(from, size);
		while (end > 0) {
			check(signal);
			const start = Math.max(0, end - this.chunk);
			let bytes = await this.read(start, end - start, signal);
			check(signal);
			let base = start;
			if (start > 0) {
				const lf = bytes.indexOf(LF);
				if (lf >= 0 && lf + 1 < bytes.length) {
					bytes = bytes.subarray(lf + 1);
					base = start + lf + 1;
				}
			}
			const hit = findIn(bytes, found, true);
			if (hit) return [base + hit[0], base + hit[1]];
			end = base;
			progress((from - end) / Math.max(from, 1));
		}
		return null;
	}

	// --- what shows ---

	/** frame is the rows the view shows now: text rows with their line numbers (null for a row that continues a line), or hex rows; what shows then (shows, searchFrom). */
	async frame(): Promise<Frame> {
		const frame = await this.layoutFrame();
		this.shown = { top: frame.top, bottom: frame.bottom };
		return frame;
	}

	private async layoutFrame(): Promise<Frame> {
		const top = this.top;
		if (this.hex) {
			const bytes = await this.pages.slice(top, top + this.rows * this.perRow);
			const digits = hexDigits(this.size);
			const rows: HexRow[] = [];
			for (let at = 0; at < bytes.length; at += this.perRow) {
				rows.push({ start: top + at, ...hexRow(bytes.subarray(at, at + this.perRow), top + at, digits, this.perRow), bytes: bytes.subarray(at, at + this.perRow) });
			}
			return { kind: "hex", top, rows, bottom: top + bytes.length };
		}
		const rows = await this.rowsFrom(top, this.rows);
		const { line, exact } = await this.lineAt(rows[0]?.start ?? top);
		let number = line;
		const lines = rows.map((row, index) => {
			if (index > 0 && row.lineStart) number++;
			return row.lineStart ? number : null;
		});
		return { kind: "text", top, rows, lines, first: line, exact, bottom: rows[rows.length - 1]?.end ?? top };
	}
}

/** HexRow is a row of hex mode. */
export interface HexRow {
	start: number;
	offset: string;
	hex: string;
	ascii: string;
	bytes: Uint8Array;
}

/** Frame is what the view shows. */
export type Frame =
	| { kind: "text"; top: number; rows: Row[]; lines: (number | null)[]; first: number; exact: boolean; bottom: number }
	| { kind: "hex"; top: number; rows: HexRow[]; bottom: number };

/** formatCount writes a count with thousands separators: 50,000. */
export function formatCount(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

/** parseLine reads a line number ("25000", "25,000"); NaN for none. */
export function parseLine(text: string): number {
	const clean = text.trim().replace(/[,_\s]/g, "");
	return /^\d+$/.test(clean) ? Number(clean) : NaN;
}

/** parseOffset reads an offset in bytes: decimal, 0x hex, 0o octal, 0b binary ("_" between digits); NaN for none. */
export function parseOffset(text: string): number {
	const clean = text.trim().replace(/_/g, "").toLowerCase();
	if (/^0x[0-9a-f]+$/.test(clean)) return parseInt(clean.slice(2), 16);
	if (/^0o[0-7]+$/.test(clean)) return parseInt(clean.slice(2), 8);
	if (/^0b[01]+$/.test(clean)) return parseInt(clean.slice(2), 2);
	return /^\d+$/.test(clean) ? Number(clean) : NaN;
}

/** parsePercent reads a share of the file ("50", "50%", "12.5"); NaN for none or one out of 0 to 100. */
export function parsePercent(text: string): number {
	const clean = text.trim().replace(/%$/, "").trim();
	if (!/^\d+(\.\d+)?$|^\.\d+$/.test(clean)) return NaN;
	const value = Number(clean);
	return value >= 0 && value <= 100 ? value : NaN;
}
