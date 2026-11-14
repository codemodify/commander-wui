// Tests of the menus' cursor: node --test web/src/panes/*.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { menuChord, stepCursor } from "./menu.ts";

test("a menu's cursor opens on its first item, the pack menu's too (no letters)", () => {
	// the pack menu: a kind of archive per row, none with a letter
	assert.equal(stepCursor([true, true, true], -1, "Home"), 0);
	// a dimmed first row and a separator are passed over
	assert.equal(stepCursor([false, false, true, true], -1, "Home"), 2);
	assert.equal(stepCursor([false, false], -1, "Home"), -1);
	assert.equal(stepCursor([], -1, "ArrowDown"), -1);
});

test("Up and Down step over separators and dimmed rows, around the ends, as the desktop's menus", () => {
	const rows = [true, false, true, true, false];
	assert.equal(stepCursor(rows, 0, "ArrowDown"), 2);
	assert.equal(stepCursor(rows, 2, "ArrowDown"), 3);
	assert.equal(stepCursor(rows, 3, "ArrowDown"), 0);
	assert.equal(stepCursor(rows, 0, "ArrowUp"), 3);
	assert.equal(stepCursor(rows, 2, "ArrowUp"), 0);
	assert.equal(stepCursor([true], 0, "ArrowDown"), 0);
	// nowhere yet: Down lands on the first, Up on the last
	assert.equal(stepCursor(rows, -1, "ArrowDown"), 0);
	assert.equal(stepCursor(rows, -1, "ArrowUp"), 3);
});

test("Home and End go to the first and the last row that can take the cursor", () => {
	const rows = [false, true, true, false, true, false];
	assert.equal(stepCursor(rows, 4, "Home"), 1);
	assert.equal(stepCursor(rows, 1, "End"), 4);
});

test("the keys a menu showing takes from the panes: the arrows, Home, End, Enter; not Escape, letters or chords", () => {
	for (const chord of ["ArrowUp", "ArrowDown", "Home", "End", "Enter", "ArrowRight", "ArrowLeft"]) assert.ok(menuChord(chord), chord);
	for (const chord of ["Escape", "P", "Shift+ArrowDown", "Ctrl+Home", "Space", "Tab"]) assert.ok(!menuChord(chord), chord);
});
