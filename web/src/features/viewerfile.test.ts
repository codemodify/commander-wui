// Tests of the quick viewer's file: node --test web/src/features/viewerfile.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
	FileView, LineIndex, Pages, Stopped, byteOffset, decode, findIn, formatCount, hexDigits, hexPerRow, hexRow, layout, matcher,
	parseLine, parseOffset, parsePercent, rowText, type ReadAt,
} from "./viewerfile.ts";

const encoder = new TextEncoder();

/** reader reads bytes in memory, counting its reads and the bytes they asked for. */
function reader(bytes: Uint8Array): ReadAt & { reads: number; asked: number } {
	const read = (async (offset: number, limit: number, signal?: AbortSignal) => {
		assert.ok(limit > 0, `a read of ${limit} bytes at ${offset}`);
		read.reads++;
		read.asked += limit;
		await Promise.resolve();
		if (signal?.aborted) throw new Error("aborted");
		return bytes.slice(offset, offset + limit);
	}) as ReadAt & { reads: number; asked: number };
	read.reads = 0;
	read.asked = 0;
	return read;
}

/** big is lines "line N: …" from 1 to n. */
function big(n: number): Uint8Array {
	const lines: string[] = [];
	for (let i = 1; i <= n; i++) lines.push(`line ${i}: the quick brown fox jumps over the lazy dog`);
	return encoder.encode(lines.join("\n") + "\n");
}

test("Pages: reads a page at a time, keeps a bounded number, slices across pages", async () => {
	const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
	const read = reader(bytes);
	const pages = new Pages(read, bytes.length, 100, 3);
	assert.deepEqual(await pages.slice(95, 210), bytes.slice(95, 210));
	assert.equal(read.reads, 3);
	await pages.slice(100, 150); // kept
	assert.equal(read.reads, 3);
	await pages.slice(500, 510); // the oldest (page 0) makes room
	await pages.slice(0, 10);
	assert.equal(read.reads, 5);
	assert.equal(await pages.byteAt(999), 999 % 251);
	assert.equal(await pages.byteAt(1000), -1);
	const text = encoder.encode("a\nbb\nccc\n".repeat(30));
	const lines = new Pages(reader(text), text.length, 7, 2);
	assert.equal(await lines.count(0, text.length, 10), 90);
	assert.equal(await lines.indexByte(2, text.length, 10), 4);
	assert.equal(await lines.lastIndexByte(0, 8, 10), 4);
	assert.equal(await lines.nth(0, 3, 10), 8);
	assert.equal(await lines.nth(0, 91, 10), -1);
});

test("LineIndex: counts as far as read, its marks bounded", () => {
	const index = new LineIndex(4, 4);
	index.add(encoder.encode("ab\ncd\nef\ngh\nij\nkl\n"));
	assert.equal(index.lines, 6);
	assert.ok(index.marks.length <= 5);
	assert.deepEqual(index.base(6), { start: 0, lines: 0 });
	assert.equal(index.total(18), 6);
	assert.equal(index.lineBase(7), null);
	const at = index.lineBase(5)!;
	assert.ok(at.lines < 5 && at.start <= 12);
	const open = new LineIndex(4);
	open.add(encoder.encode("a\nb"));
	assert.equal(open.total(3), 2);
	assert.equal(open.base(4), null);
});

test("layout: tabs, control characters, invalid UTF-8, CR LF, wide characters, wrapping", () => {
	const rows = layout(encoder.encode("a\tb\x01\r\n"), 100, 0, true);
	assert.equal(rows.length, 1);
	assert.equal(rowText(rows[0]!), "a       b^A");
	assert.equal(rows[0]!.start, 100);
	assert.equal(rowText(layout(Uint8Array.of(0x61, 0xff, 0x62), 0, 0, true)[0]!), "a�b");
	assert.equal(rowText(layout(encoder.encode("héllo"), 0, 0, true)[0]!), "héllo");
	const wrapped = layout(encoder.encode("abcdefghij\n"), 0, 4, true);
	assert.deepEqual(wrapped.map(rowText), ["abcd", "efgh", "ij"]);
	assert.deepEqual(wrapped.map((row) => row.start), [0, 4, 8]);
	assert.deepEqual(wrapped.map((row) => row.lineStart), [true, false, false]);
	const cjk = layout(encoder.encode("漢字漢字"), 0, 5, true);
	assert.deepEqual(cjk.map(rowText), ["漢字", "漢字"]);
	assert.equal(cjk[1]!.start, 6);
	assert.deepEqual(layout(encoder.encode("\n"), 7, 10, true).map(rowText), [""]);
});

test("hex: rows as terminal-ui-widgets' Viewer writes them", () => {
	const row = hexRow(encoder.encode("Hello, world\n\x00\x01\xff"), 0, 8, 16);
	assert.equal(row.offset, "00000000");
	assert.equal(row.hex, "48 65 6c 6c 6f 2c 20 77  6f 72 6c 64 0a 00 01 c3");
	assert.equal(row.ascii, "Hello, world....");
	assert.equal(hexRow(Uint8Array.of(1, 2), 32, 8, 4).hex, "01 02      ");
	assert.equal(hexDigits(100), 8);
	assert.equal(hexDigits(2 ** 33), 9);
	assert.equal(hexPerRow(80, 8), 16);
	assert.equal(hexPerRow(50, 8), 8);
	assert.equal(hexPerRow(20, 8), 4);
});

test("pieces: a long line in parts, each byte's piece found back from any byte", async () => {
	// lines of many lengths, some longer than the segment
	const parts: string[] = [];
	for (let i = 0; i < 40; i++) parts.push("x".repeat((i * 37) % 90) + (i % 7 === 0 ? "y".repeat(70) : ""));
	const bytes = encoder.encode(parts.join("\n"));
	const view = new FileView(reader(bytes), bytes.length, { pageSize: 16, pageCount: 4, segment: 32 });
	const starts: number[] = [];
	for (let s = 0; s < bytes.length; s = await view.pieceEnd(s)) starts.push(s);
	for (let q = 0; q < bytes.length; q++) {
		const expected = starts.filter((s) => s <= q).pop();
		assert.equal(await view.pieceStart(q), expected, `byte ${q}`);
	}
	for (let i = 1; i < starts.length; i++) assert.ok(starts[i]! - starts[i - 1]! <= 2 * 32 || bytes[starts[i]! - 1] === 10);
});

test("FileView: scrolling down and back up gives the same rows, wrapped or not", async () => {
	const bytes = encoder.encode(Array.from({ length: 300 }, (_, i) => "w".repeat((i * 13) % 50)).join("\n") + "\n");
	for (const wrap of [true, false]) {
		const view = new FileView(reader(bytes), bytes.length, { pageSize: 64, pageCount: 4, segment: 40 });
		await view.setWrap(wrap);
		await view.setLayout(17, 5, 16);
		const tops: number[] = [view.top];
		for (;;) {
			await view.scroll(1);
			if (view.top === tops[tops.length - 1]) break;
			tops.push(view.top);
		}
		assert.ok(tops.length > 300, `${tops.length} rows`);
		assert.equal(view.top, await view.endTop());
		for (let i = tops.length - 2; i >= 0; i--) {
			await view.scroll(-1);
			assert.equal(view.top, tops[i], `row ${i}`);
		}
		await view.scroll(7);
		assert.equal(view.top, tops[7]);
		await view.scroll(-3);
		assert.equal(view.top, tops[4]);
		await view.scroll(-1000);
		assert.equal(view.top, 0);
		await view.goToPercent(100);
		const frame = await view.frame();
		assert.equal(frame.bottom, bytes.length);
		assert.equal(frame.rows.length, 5);
	}
});

test("FileView: line numbers, exact once counted, estimated before; go to a line, an offset, a percent", async () => {
	const bytes = big(5000);
	const read = reader(bytes);
	const view = new FileView(read, bytes.length, { pageSize: 4096, chunk: 8192 });
	await view.setLayout(200, 10, 16);
	const before = await view.lineAt(100_000);
	assert.equal(before.exact, false);
	await view.goToLine(2500);
	let frame = await view.frame();
	assert.equal(frame.kind, "text");
	if (frame.kind !== "text") return;
	assert.equal(frame.first, 2500);
	assert.equal(frame.exact, true);
	assert.ok(rowText(frame.rows[0]!).startsWith("line 2500:"));
	assert.deepEqual(frame.lines.slice(0, 3), [2500, 2501, 2502]);
	assert.ok(view.index.scanned < bytes.length, "counted only as far as needed");
	await view.goToLine(999_999); // past the end: the end at the bottom
	frame = await view.frame();
	assert.ok(frame.kind === "text" && rowText(frame.rows[frame.rows.length - 1]!).startsWith("line 5000:"));
	const at = new TextDecoder().decode(bytes).indexOf("line 4000:");
	await view.goToOffset(at + 3);
	frame = await view.frame();
	assert.ok(frame.kind === "text" && frame.first === 4000 && frame.rows[0]!.start === at);
	await view.goToPercent(50);
	frame = await view.frame();
	assert.ok(frame.kind === "text" && frame.first > 2400 && frame.first < 2600);
	// wrapped narrow, the line's next row has no number
	await view.setLayout(20, 6, 16);
	await view.goToLine(10);
	frame = await view.frame();
	assert.ok(frame.kind === "text");
	if (frame.kind === "text") assert.deepEqual(frame.lines.slice(0, 4), [10, null, null, 11]);
	await view.count({ offset: bytes.length });
	assert.equal(view.index.total(bytes.length), 5000);
});

test("FileView: hex mode keeps the place, its rows are 16 bytes", async () => {
	const bytes = big(100);
	const view = new FileView(reader(bytes), bytes.length);
	await view.setLayout(100, 4, 16);
	await view.goToLine(50);
	const at = view.top;
	await view.setHex(true);
	assert.equal(view.top, Math.floor(at / 16) * 16);
	const frame = await view.frame();
	assert.equal(frame.kind, "hex");
	if (frame.kind === "hex") {
		assert.equal(frame.rows.length, 4);
		assert.match(frame.rows.map((row) => row.ascii).join(""), /line 50:/);
	}
	await view.setHex(false);
	const back = await view.frame();
	assert.ok(back.kind === "text" && back.first === 50);
});

test("find: text, regular expressions, ignoring case, backward, across chunks; hex bytes", async () => {
	const bytes = big(3000);
	const view = new FileView(reader(bytes), bytes.length, { chunk: 1000 });
	const text = (hit: [number, number] | null) => (hit ? new TextDecoder().decode(bytes.slice(hit[0], hit[1])) : null);
	const forward = { text: "line 2999:", regexp: false, ignoreCase: false, backward: false };
	const hit = await view.find(forward, 0);
	assert.equal(text(hit), "line 2999:");
	assert.equal(await view.find(forward, hit![0] + 1), null);
	assert.equal(text(await view.find({ ...forward, text: "LINE 1500:" }, 0)), null);
	assert.equal(text(await view.find({ ...forward, text: "LINE 1500:", ignoreCase: true }, 0)), "line 1500:");
	assert.equal(text(await view.find({ ...forward, text: "^line 12\\d\\d:", regexp: true }, 0)), "line 1200:");
	const back = await view.find({ ...forward, text: "line 12\\d\\d:", regexp: true, backward: true }, hit![0]);
	assert.equal(text(back), "line 1299:");
	assert.equal(text(await view.find({ ...forward, text: "line 1:", backward: true }, back![0])), "line 1:");
	assert.equal(await view.find({ ...forward, text: "line 1:", backward: true }, 0), null);
	assert.throws(() => matcher({ ...forward, text: "(", regexp: true }, false));
	view.hex = true;
	const bytesHit = await view.find({ ...forward, text: "6c 69 6e 65 20 33" }, 0);
	assert.equal(text(bytesHit), "line 3");
	// UTF-8 before a match: its offset in bytes
	const utf = encoder.encode("ééé\n€ x marks\n");
	const small = new FileView(reader(utf), utf.length);
	const found = await small.find({ ...forward, text: "x" }, 0);
	assert.deepEqual(found, [utf.indexOf(0x78), utf.indexOf(0x78) + 1]);
	const raw = Uint8Array.of(0xff, 0xfe, 0x61, 0x62);
	assert.deepEqual(findIn(raw, matcher({ ...forward, text: "ab" }, false), false), [2, 4]);
	assert.equal(decode(raw, false), "��ab");
	assert.equal(byteOffset(encoder.encode("😀a"), 2, false), 4);
});

/** firstLine is the line the view's first row shows (big's lines are numbered). */
async function firstLine(view: FileView): Promise<number> {
	const frame = await view.frame();
	assert.equal(frame.kind, "text");
	return frame.kind === "text" ? Number(/^line (\d+):/.exec(rowText(frame.rows[0]!))![1]) : NaN;
}

/** reveals finds a search as the viewer does (from where goframework's Viewers start, next or not) and reveals the match. */
async function reveals(view: FileView, text: string, backward: boolean, next = false): Promise<[number, number]> {
	const hit = await view.find({ text, regexp: false, ignoreCase: false, backward }, view.searchFrom(backward, next));
	assert.ok(hit, `${text} found`);
	view.match = hit;
	await view.reveal(hit[0]);
	return hit;
}

test("reveal: a match off the screen a third of the way down, forward and backward; on the screen the view stays", async () => {
	const bytes = big(1000);
	const view = new FileView(reader(bytes), bytes.length, { pageSize: 4096, chunk: 8192 });
	await view.setLayout(200, 12, 16); // 12 rows: 4 above the match
	await view.goToLine(100);
	assert.equal(await firstLine(view), 100);
	// forward, off the screen: the match's row with a third of the page above it
	await reveals(view, "line 500:", false);
	assert.equal(await firstLine(view), 496);
	// backward from the bottom, off the screen
	await reveals(view, "line 200:", true);
	assert.equal(await firstLine(view), 196);
	// on the screen (rows 196 to 207): the view does not move, forward or backward, next or previous
	await reveals(view, "line 205:", false);
	assert.equal(await firstLine(view), 196);
	await reveals(view, "line 20", true, true); // previous from the match shown: line 204's
	assert.equal(new TextDecoder().decode(bytes.slice(view.match![0], view.match![0] + 9)), "line 204:");
	assert.equal(await firstLine(view), 196);
	await reveals(view, "line 197:", true, true);
	assert.equal(await firstLine(view), 196);
	await reveals(view, "line 207:", false, true); // the last row
	assert.equal(await firstLine(view), 196);
	// just off the screen, either side: moved, the match a third down
	await reveals(view, "line 208:", false, true);
	assert.equal(await firstLine(view), 204);
	await reveals(view, "line 203:", true, true);
	assert.equal(await firstLine(view), 199);
	// a backward search starts from the bottom: what the screen shows is found first
	await reveals(view, "line 2", true);
	assert.match(new TextDecoder().decode(bytes.slice(view.match![0], view.match![1] + 2)), /^line 2\d\d/);
	assert.equal(await firstLine(view), 199, "the match was on the screen");
});

test("reveal: near the start and the end of the file; wrapped rows; hex by rows", async () => {
	const bytes = big(1000);
	const view = new FileView(reader(bytes), bytes.length, { pageSize: 4096, chunk: 8192 });
	await view.setLayout(200, 12, 16);
	await view.goToLine(500);
	await firstLine(view);
	// near the start: fewer rows above it, the first line at the top
	await reveals(view, "line 2:", true);
	assert.equal(await firstLine(view), 1);
	// near the end: the end at the bottom, the match further down than a third
	await reveals(view, "line 998:", false);
	assert.equal(await firstLine(view), 989);
	assert.equal(view.top, await view.endTop());
	// wrapped: a third of the rows above it, not of the lines (each line is 2 rows of 30)
	await view.setLayout(30, 12, 16);
	await view.goToLine(1);
	await firstLine(view);
	await reveals(view, "line 300:", false);
	const frame = await view.frame();
	assert.ok(frame.kind === "text" && frame.first === 298 && rowText(frame.rows[4]!).startsWith("line 300:"), "4 rows (2 lines) above it");
	// hex: the match's row with a third of the rows above it, unless it shows
	await view.setLayout(200, 12, 16);
	await view.setHex(true);
	await view.goToOffset(0);
	await view.frame();
	const at = (line: number) => new TextDecoder().decode(bytes).indexOf(`line ${line}:`);
	await reveals(view, "6c 69 6e 65 20 34 30 30 3a", false); // "line 400:"
	assert.equal(view.match![0], at(400));
	assert.equal(view.top, Math.floor(at(400) / 16) * 16 - 4 * 16);
	const top = view.top;
	await view.frame();
	await reveals(view, "6c 69 6e 65 20 34 30 31 3a", false, true); // line 401, on the screen
	assert.equal(view.top, top);
	await reveals(view, "6c 69 6e 65 20 31 3a", true); // line 1, near the start
	assert.equal(view.top, 0);
	await view.frame();
	await reveals(view, "6c 69 6e 65 20 31 30 30 30 3a", false); // line 1000, near the end
	assert.equal(view.top, await view.endTop());
});

test("find and count: progress, and a signal stops them", async () => {
	const bytes = big(20000);
	const view = new FileView(reader(bytes), bytes.length, { chunk: 4096 });
	const seen: number[] = [];
	const control = new AbortController();
	const search = view.find({ text: "not there", regexp: false, ignoreCase: false, backward: false }, 0, control.signal, (done) => {
		seen.push(done);
		if (done > 0.3) control.abort();
	});
	await assert.rejects(search, Stopped);
	assert.ok(seen.length > 3 && seen.every((one, i) => i === 0 || one >= seen[i - 1]!));
	const stop = new AbortController();
	const counting = view.count({ lines: 19000 }, stop.signal);
	stop.abort();
	await assert.rejects(counting, Stopped);
	view.stopCount();
	await view.count({ lines: 19000 });
	assert.ok(view.index.lines >= 19000);
});

test("parsing what go to asks", () => {
	assert.equal(parseLine("25,000"), 25000);
	assert.ok(Number.isNaN(parseLine("x")));
	assert.equal(parseOffset("0x1000"), 4096);
	assert.equal(parseOffset("4_096"), 4096);
	assert.equal(parseOffset("0b101"), 5);
	assert.ok(Number.isNaN(parseOffset("-1")));
	assert.equal(parsePercent("50%"), 50);
	assert.equal(parsePercent("12.5"), 12.5);
	assert.ok(Number.isNaN(parsePercent("101")));
	assert.equal(formatCount(50000), "50,000");
});
