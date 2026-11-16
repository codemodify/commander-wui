// The dispatcher's table against the help: every key header.ts's keymap
// lists is bound (by the dispatcher, or by whom boundElsewhere names), and
// nothing else is; each "X then Y" row is a letter menu's item and each
// letter menu's item is a row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bindingUIs, bindings, boundElsewhere, chordOf, filesOnly, inTerminal, letterMenus, sharedLetters, notInWeb, printable, type LetterItem } from "./keytable.ts";

type Keymap = [string, [string, string][]][];

/** keymap is header.ts's, read from its source (the help's table, the owner's list). */
function keymap(): Keymap {
	const source = readFileSync(new URL("../features/header.ts", import.meta.url), "utf8");
	const start = source.indexOf("const keymap");
	assert.ok(start >= 0, "header.ts has no keymap");
	const open = source.indexOf("= [", start);
	const end = source.indexOf("\n];", open);
	return new Function(`return ${source.slice(open + 2, end + 2)};`)() as Keymap;
}

const names: Record<string, string> = {
	"Arrow Up": "ArrowUp", "Arrow Down": "ArrowDown", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Esc: "Escape",
};
const order = ["Ctrl", "Shift", "Alt", "Meta"];

/** chord writes one of the help's keys ("Alt+Shift+Left") as chordOf does ("Shift+Alt+ArrowLeft"). */
function chord(modifiers: string[], key: string): string {
	const sorted = [...modifiers].sort((a, b) => order.indexOf(a) - order.indexOf(b));
	return [...sorted, names[key] ?? key].join("+");
}

/** split reads "Mod+Key" into its modifiers and its key. */
function split(text: string): [string[], string] {
	const parts = text.split("+");
	return [parts.slice(0, -1), parts[parts.length - 1]!];
}

/** helpKeys are the help's rows as chords (alternatives apart) and "X then Y" rows as paths of a chord and letters. */
function helpKeys(): { chords: Set<string>; paths: Set<string> } {
	const chords = new Set<string>();
	const paths = new Set<string>();
	for (const [, rows] of keymap()) {
		for (const [raw] of rows) {
			if (raw === "—") continue;
			const keys = raw.replace(/\s*\(.*\)$/, "");
			if (keys === "printable keys") {
				chords.add("printable");
				continue;
			}
			if (keys.includes(" then ")) {
				const [first, ...letters] = keys.split(" then ");
				const [modifiers, key] = split(first!);
				const menu = chord(modifiers, key);
				chords.add(menu);
				paths.add([menu, ...letters.map((letter) => letter.toUpperCase())].join(" "));
				continue;
			}
			// "Shift+Home / End": an alternative without modifiers takes the first's
			let inherited: string[] = [];
			keys.split(" / ").forEach((alternative, index) => {
				let [modifiers, key] = split(alternative);
				if (index === 0) inherited = modifiers;
				else if (modifiers.length === 0) modifiers = inherited;
				chords.add(chord(modifiers, key));
			});
		}
	}
	return { chords, paths };
}

/** leaves are a letter menu's items as paths of its chord and the letters to them. */
function leaves(prefix: string, items: readonly LetterItem[], into: Set<string>): Set<string> {
	for (const item of items) {
		const path = `${prefix} ${item.key}`;
		if (item.children?.length) leaves(path, item.children, into);
		else into.add(path);
	}
	return into;
}

const sorted = (set: Iterable<string>) => [...set].sort();

test("every key the help lists is bound, and nothing else", () => {
	const { chords } = helpKeys();
	const bound = new Set([...Object.keys(bindings), "printable", ...Object.keys(boundElsewhere), ...notInWeb]);
	assert.deepEqual(sorted(bound), sorted(chords));
	for (const key of [...Object.keys(boundElsewhere), ...notInWeb]) assert.ok(!(key in bindings), `${key} is bound by the dispatcher too`);
	for (const key of inTerminal) assert.ok(key in bindings, `${key} (from a terminal) is not bound`);
	for (const action of filesOnly) assert.ok(Object.values(bindings).includes(action), `${action} is no binding's`);
});

test("each X then Y row is a letter menu's item, and each item a row", () => {
	const { paths } = helpKeys();
	const items = new Set<string>();
	for (const [menu, list] of Object.entries(letterMenus)) leaves(menu, list, items);
	assert.deepEqual(sorted(items), sorted(paths));
	const menus = Object.entries(bindings).filter(([, action]) => action === "letterMenu").map(([key]) => key);
	assert.deepEqual(sorted(menus), sorted(Object.keys(letterMenus)));
});

test("a letter menu's letters are one each, and each item does something or opens a submenu", () => {
	const check = (where: string, items: readonly LetterItem[]) => {
		const shared = sharedLetters[where] ?? {};
		const letters = items.filter((item) => !shared[item.key.toUpperCase()]).map((item) => item.key.toUpperCase());
		assert.equal(new Set(letters).size, letters.length, `${where}: a letter twice`);
		for (const [letter, actions] of Object.entries(shared)) {
			assert.deepEqual(items.filter((item) => item.key.toUpperCase() === letter).map((item) => item.action), actions, `${where} ${letter}: the pair sharing it`);
		}
		for (const item of items) {
			assert.ok(item.key.length === 1, `${where}: "${item.key}" is not one key`);
			assert.ok(!!item.action !== !!item.children?.length, `${where} ${item.key}: an action or a submenu`);
			if (item.children) check(`${where} ${item.key}`, item.children);
		}
	};
	for (const [menu, items] of Object.entries(letterMenus)) check(menu, items);
});

test("the dispatcher binds keys through the table only", () => {
	const source = readFileSync(new URL("./keys.ts", import.meta.url), "utf8");
	assert.doesNotMatch(source, /\.key\s*===|case\s+"/, "keys.ts compares keys itself");
});

test("chordOf", () => {
	const event = (key: string, code: string, mods: string[] = []) => ({
		key, code, ctrlKey: mods.includes("Ctrl"), shiftKey: mods.includes("Shift"), altKey: mods.includes("Alt"), metaKey: mods.includes("Meta"),
	});
	const cases: [ReturnType<typeof event>, string][] = [
		[event("F", "KeyF", ["Ctrl", "Shift"]), "Ctrl+Shift+F"],
		[event("∑", "KeyW", ["Ctrl", "Shift", "Alt"]), "Ctrl+Shift+Alt+W"],
		[event("ArrowLeft", "ArrowLeft", ["Alt", "Shift"]), "Shift+Alt+ArrowLeft"],
		[event(" ", "Space"), "Space"],
		[event("Tab", "Tab", ["Ctrl", "Shift"]), "Ctrl+Shift+Tab"],
		[event("F10", "F10", ["Shift"]), "Shift+F10"],
		[event("Escape", "Escape"), "Escape"],
		[event("q", "KeyQ", ["Ctrl"]), "Ctrl+Q"],
		// the text sizes: by the key's place, whatever Shift or the keypad make of it
		[event("=", "Equal", ["Ctrl"]), "Ctrl+="],
		[event("+", "Equal", ["Ctrl", "Shift"]), "Ctrl+Shift+="],
		[event("_", "Minus", ["Ctrl", "Shift"]), "Ctrl+Shift+-"],
		[event(")", "Digit0", ["Ctrl", "Shift"]), "Ctrl+Shift+0"],
		[event("+", "NumpadAdd", ["Ctrl"]), "Ctrl+="],
		[event("-", "NumpadSubtract", ["Ctrl"]), "Ctrl+-"],
		[event("0", "Digit0", ["Ctrl"]), "Ctrl+0"],
	];
	for (const [given, want] of cases) assert.equal(chordOf(given), want);
	assert.ok(printable(event("n", "KeyN")));
	assert.ok(printable(event(".", "Period")));
	assert.ok(printable(event("N", "KeyN", ["Shift"])));
	assert.ok(!printable(event(" ", "Space")));
	assert.ok(!printable(event("n", "KeyN", ["Ctrl"])));
	// no chord is a printable key's: those are type-to-search's and the letter menus'
	for (const key of Object.keys(bindings)) assert.ok(key.includes("+") || key.length > 1, key);
});

test("the text sizes' keys are the web's and the desktop's, the terminal's from a terminal too", () => {
	for (const [chord, uis] of Object.entries(bindingUIs)) {
		assert.ok(chord in bindings, `${chord} is not bound`);
		assert.deepEqual([...uis], ["web", "desktop"]);
	}
	for (const chord of ["Ctrl+Shift+=", "Ctrl+Shift+-", "Ctrl+Shift+0"]) assert.ok(inTerminal.has(chord), chord);
	for (const chord of ["Ctrl+=", "Ctrl+-", "Ctrl+0"]) assert.ok(!inTerminal.has(chord), `${chord} is a program's in a terminal`);
});
