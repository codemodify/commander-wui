// Tests of a terminal tab's path row: node --test web/src/panes/termnav.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TerminalState } from "../commanderapi.ts";
import { terminalButtons, terminalFolder, terminalHistory, terminalTarget } from "./termnav.ts";

const state = (more: Partial<TerminalState>): TerminalState => ({ id: "t", ...more });

test("Back, Forward and Up only while the shell is ready, and somewhere to go; Refresh until it exits", () => {
	const history = ["/home", "/home/docs", "/home/docs/notes"];
	assert.deepEqual(terminalButtons(state({ folder: "/home/docs", ready: true, history, historyIndex: 1 })), { back: true, forward: true, up: true, refresh: true });
	assert.deepEqual(terminalButtons(state({ folder: "/home/docs", ready: false, history, historyIndex: 1 })), { back: false, forward: false, up: false, refresh: true });
	assert.deepEqual(terminalButtons(state({ folder: "/home", ready: true, history, historyIndex: 0 })), { back: false, forward: true, up: true, refresh: true });
	assert.deepEqual(terminalButtons(state({ folder: "/", ready: true, history: ["/"] })), { back: false, forward: false, up: false, refresh: true });
	assert.deepEqual(terminalButtons(state({ folder: "C:\\Users", ready: true })), { back: false, forward: false, up: false, refresh: true });
	assert.deepEqual(terminalButtons(state({ folder: "/home", ready: true, exited: true })), { back: false, forward: false, up: false, refresh: false });
	assert.deepEqual(terminalButtons(undefined), { back: false, forward: false, up: false, refresh: false });
});

test("the path row shows the shell's folder, a dash while not known", () => {
	assert.equal(terminalFolder(state({ folder: "/home/a b" })), "/home/a b");
	assert.equal(terminalFolder(state({})), "—");
});

test("the history lists behind and ahead, the nearest first, with their index", () => {
	const at = state({ history: ["/a", "/b", "/c", "/d"], historyIndex: 2 });
	assert.deepEqual(terminalHistory(at, "back"), [{ index: 1, folder: "/b" }, { index: 0, folder: "/a" }]);
	assert.deepEqual(terminalHistory(at, "forward"), [{ index: 3, folder: "/d" }]);
	assert.deepEqual(terminalHistory(state({}), "back"), []);
});

test("CD into takes an absolute folder as it is, another from the shell's folder", () => {
	assert.equal(terminalTarget("/home", "/etc"), "/etc");
	assert.equal(terminalTarget("/home/", "docs/x"), "/home/docs/x");
	assert.equal(terminalTarget("/home", "  "), null);
	assert.equal(terminalTarget("", "docs"), null);
});

test("the page keeps the path row for a terminal tab and names it by the daemon, not the shell's title", () => {
	const pane = readFileSync(new URL("./pane.ts", import.meta.url), "utf8");
	assert.match(pane, /el\.pathRow\.hidden = false/);
	const terminals = readFileSync(new URL("../features/terminals.ts", import.meta.url), "utf8");
	assert.doesNotMatch(terminals, /onTitle: \(/);
	assert.doesNotMatch(terminals, /setTab: \{ tab: entry\.tab, title/);
});
