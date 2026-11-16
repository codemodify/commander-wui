// Tests of the quick viewer's colours: node --test web/src/features/viewercolours.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { Colouring, absolute, block, kindName, pieces, statusMode } from "./viewercolours.ts";

test("absolute turns triples from an offset into start, end, kind", () => {
	assert.deepEqual(absolute([0, 3, 1, 4, 2, 6], 100), [100, 103, 1, 104, 106, 6]);
	assert.deepEqual(absolute([], 5), []);
});

test("kindName names commanderd's kinds", () => {
	assert.equal(kindName(1), "keyword");
	assert.equal(kindName(6), "string");
	assert.equal(kindName(20), "deleted");
	assert.equal(kindName(99), "plain");
});

test("pieces cut a row by kinds and the match", () => {
	const parts = ["k", "e", "y", " ", "\"", "v", "\"", " "];
	const starts = [10, 11, 12, 13, 14, 15, 16, 17];
	assert.deepEqual(pieces(parts, starts, [10, 13, 2, 14, 17, 6], null), [
		{ text: "key", kind: 2, marked: false },
		{ text: " ", kind: 0, marked: false },
		{ text: "\"v\"", kind: 6, marked: false },
		{ text: " ", kind: 0, marked: false },
	]);
	// the match splits a run; a part of several bytes (a tab, a wide character) takes its first byte's kind
	assert.deepEqual(pieces(parts, starts, [10, 13, 2], [11, 15]), [
		{ text: "k", kind: 2, marked: false },
		{ text: "ey", kind: 2, marked: true },
		{ text: " \"", kind: 0, marked: true },
		{ text: "v\" ", kind: 0, marked: false },
	]);
	assert.deepEqual(pieces(["\t", "x"], [0, 1], [0, 1, 8], null), [{ text: "\t", kind: 8, marked: false }, { text: "x", kind: 0, marked: false }]);
});

test("statusMode tells the language and what is on, not in hex", () => {
	assert.equal(statusMode(42, "wrap", "", false, false), "42% wrap");
	assert.equal(statusMode(42, "wrap", "json", false, false), "42% wrap · json");
	assert.equal(statusMode(7, "cut", "json", true, true), "7% cut · json, coloured · formatted");
	assert.equal(statusMode(7, "hex", "json", true, false), "7% hex");
});

test("Colouring asks each block once, keeps it, and tells when one comes", async () => {
	const asked: number[] = [];
	let changed = 0;
	const colouring = new Colouring(async (offset, limit) => {
		asked.push(offset);
		assert.equal(limit, block);
		return { spans: [0, 2, 1, 5, 3, 6], exact: true };
	}, 3 * block, () => changed++);
	assert.deepEqual(colouring.spans(0, 100), []);
	assert.deepEqual(colouring.spans(10, 20), []);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(asked, [0]);
	assert.equal(changed, 1);
	assert.deepEqual(colouring.spans(0, 100), [0, 2, 1, 5, 8, 6]);
	assert.deepEqual(colouring.spans(3, 6), [5, 8, 6]);
	// a row across two blocks asks the second; nothing past the end
	colouring.spans(block - 10, block + 10);
	colouring.spans(3 * block, 3 * block + 10);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(asked, [0, block]);
	assert.deepEqual(colouring.spans(block, block + 4), [block, block + 2, 1]);
	colouring.close();
});

test("Colouring asks a guessed block again until it is exact", async () => {
	let calls = 0;
	const colouring = new Colouring(async () => {
		calls++;
		return calls < 3 ? { spans: [0, 1, 1], exact: false } : { spans: [0, 1, 2], exact: true };
	}, block, () => {});
	colouring.spans(0, 10);
	await new Promise((resolve) => setTimeout(resolve, 1000));
	assert.equal(calls, 3);
	assert.deepEqual(colouring.spans(0, 10), [0, 1, 2]);
	colouring.close();
});

test("one quick viewer: the format pages its layout in the same text view, never a second", async () => {
	// the owner, 2026-11-15: F once opened the layout in a second view under the viewer
	const { readFileSync } = await import("node:fs");
	const source = readFileSync(new URL("./viewer.ts", import.meta.url), "utf8");
	assert.equal(source.match(/new TextView\(/g)?.length, 1, "viewer.ts makes one TextView a file");
	assert.match(source, /text\.setSource\(read, update\.size/, "the layout is paged by setSource");
	assert.match(source, /text\.setSource\(entry\.raw\.read, entry\.raw\.size\)/, "F again pages the file's own bytes");
});
