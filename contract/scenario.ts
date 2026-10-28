// A scenario's shape (scenario.schema.json says the same for the Go
// drivers), and check, which holds a scenario to it: every step one of the
// vocabulary's, every ID one the contract has. The vocabulary is closed:
// every UI's driver implements every step (readme).

/** UI is a kind of renderer: the web page, the desktop UI, the terminal UI. */
export type UI = "web" | "desktop" | "terminal";

/** Value is a string, or one per UI (a UI the map leaves out skips the step). */
export type Value = string | Partial<Record<UI, string>>;

/** Common are what every step may carry. */
export interface Common {
	/** pane is the pane the step acts in or looks at; the active one when absent. */
	pane?: "left" | "right";
	/** uis are the UIs that take the step; all when absent. */
	uis?: UI[];
	/** timeout is how long an expectation waits to hold, in milliseconds (5000 by default). */
	timeout?: number;
	/** note says why the step is there. */
	note?: string;
}

export type Step = Common & (
	// --- actions ---
	/** go shows a folder on the disk in the pane's tab: a path from the home ("" the home). */
	| { go: Value }
	/** activate makes the pane the active one. */
	| { activate: "left" | "right" }
	/** cursor puts the pane's cursor on the row named so. */
	| { cursor: Value }
	/** press presses a chord, written as keytable.ts writes them ("Ctrl+Shift+F", "F5", "Enter", "B", "."). */
	| { press: Value }
	/** type types text where the keyboard is (a field, the filter, a terminal); "\n" presses Enter. */
	| { type: Value }
	/** fill replaces the text of a field the contract names (fields[].id), or picks a select's value. */
	| { fill: string; text: Value }
	/** click clicks a button the contract names (buttons[].id). */
	| { click: string }
	/** pick picks an item of the menu showing (a contract menu's "menu.item"); an entry ("allTabs.entry") by its label. */
	| { pick: string; label?: Value }
	/**
	 * dragTab drags the pane's tab titled so (the first of that title) with the mouse and drops it on a strip:
	 * onto's ("left", "right"; the pane's own when absent), before the tab at "at" there (0 the first, counted as
	 * the strip shows before the drag), after its last when "at" is absent.
	 */
	| { dragTab: Value; onto?: "left" | "right"; at?: number }
	// --- expectations: each waits up to timeout to hold ---
	/** expectPlace: the pane's folder, a path from the home ("" the home; "archive.zip!/inside" in an archive). */
	| { expectPlace: Value }
	| { expectRow: Value }
	| { expectNoRow: Value }
	/** expectOrder: the rows named are listed in this order (others may come between). */
	| { expectOrder: string[] }
	| { expectCursor: Value }
	/** expectRowIcon: the row named so shows the icon of the kind (the contract's list.rowIcons); target, when given: its name is a link's, followed by the link's mark and this target. */
	| { expectRowIcon: Value; icon: "folder" | "file"; target?: string }
	/** expectSelection: the pane's selected rows are these, no more (any order; [] none). */
	| { expectSelection: string[] }
	/** expectDialog: a dialog the contract names is open; expectNoDialog: it is not ("*": none is). */
	| { expectDialog: string }
	| { expectNoDialog: string }
	/** expectMenu: a menu the contract names shows; expectNoMenu: none does. */
	| { expectMenu: string }
	| { expectNoMenu: true }
	/** expectMenuItem: the menu showing has the item; dimmed, when given, says whether it is dimmed; lit whether it shows checked (a toggle's). */
	| { expectMenuItem: string; dimmed?: boolean; lit?: boolean }
	/** expectButton: a button the contract names, as the step says: shown, dimmed, lit (each when given). */
	| { expectButton: string; shown?: boolean; dimmed?: boolean; lit?: boolean }
	/** expectTabs: the pane has this many tabs; active, when given, is the active tab's title; titles, when given, all its tabs' in order. */
	| { expectTabs: number; active?: Value; titles?: string[] }
	/** expectFile: a path from the home exists (a file or a folder); content, when given, is the file's. */
	| { expectFile: string; content?: string }
	| { expectNoFile: string }
	/** expectViewer: the pane's quick viewer shows (true) or not; text, when given, is in what it shows; line, the line its first row shows (counted exactly). */
	| { expectViewer: boolean; text?: Value; line?: number }
	/** expectSetting: the workspace's setting has this value ("" when it is not set). */
	| { expectSetting: string; value: Value }
	/** expectTheme: the workspace's theme for the UI's kind of renderer. */
	| { expectTheme: Value }
	/** expectTerminal: the pane's terminal shows the text. */
	| { expectTerminal: Value }
);

/** Scenario is a behaviour, steps on the sample home from a fresh start. */
export interface Scenario {
	about: string;
	/** uis are the UIs it applies to; all when absent. */
	uis?: UI[];
	steps: Step[];
}

/** verbs are the steps' names: one of them, and only one, is each step's. */
export const verbs = [
	"go", "activate", "cursor", "press", "type", "fill", "click", "pick", "dragTab",
	"expectPlace", "expectRow", "expectNoRow", "expectOrder", "expectCursor", "expectRowIcon", "expectSelection", "expectDialog", "expectNoDialog", "expectMenu", "expectNoMenu",
	"expectMenuItem", "expectButton", "expectTabs", "expectFile", "expectNoFile", "expectViewer", "expectSetting", "expectTheme", "expectTerminal",
] as const;

export type Verb = (typeof verbs)[number];

/** extras are the keys a step may carry besides its verb's and the common ones. */
const extras: Partial<Record<Verb, string[]>> = {
	fill: ["text"], pick: ["label"], dragTab: ["onto", "at"], expectRowIcon: ["icon", "target"], expectMenuItem: ["dimmed", "lit"], expectButton: ["shown", "dimmed", "lit"], expectTabs: ["active", "titles"],
	expectFile: ["content"], expectViewer: ["text", "line"], expectSetting: ["value"],
};
const common = ["pane", "uis", "timeout", "note"];

/** verbOf is a step's verb. */
export function verbOf(step: Step): Verb {
	const found = verbs.filter((verb) => verb in step);
	if (found.length !== 1) throw new Error(`a step has ${found.length ? found.join(", ") : "no verb"}: ${JSON.stringify(step)}`);
	return found[0]!;
}

/** IDs are the contract's names a scenario may use. */
export interface IDs {
	buttons: Set<string>;
	fields: Set<string>;
	dialogs: Set<string>;
	menus: Set<string>;
	items: Set<string>;
	/** rowIcons are the kinds of the list's rows' icons. */
	rowIcons: Set<string>;
}

/** idsOf reads a contract's IDs: its buttons, fields, dialogs, menus and their items ("menu.item"; "menu.entry" for a menu listing entries). */
export function idsOf(contract: {
	buttons: { id: string }[]; fields: { id: string }[]; dialogs: { id: string }[];
	menus: { id: string; items: unknown[]; entries?: string }[];
	list?: { rowIcons: { kind: string }[] };
}): IDs {
	const items = new Set<string>();
	const walk = (menu: string, list: unknown[]) => {
		for (const item of list) {
			if (item === "-" || typeof item !== "object" || item === null) continue;
			const one = item as { id: string; children?: unknown[] };
			items.add(`${menu}.${one.id}`);
			if (one.children) walk(menu, one.children);
		}
	};
	for (const menu of contract.menus) {
		walk(menu.id, menu.items);
		if (menu.entries) items.add(`${menu.id}.entry`);
	}
	return {
		buttons: new Set(contract.buttons.map((button) => button.id)),
		fields: new Set(contract.fields.map((field) => field.id)),
		dialogs: new Set(contract.dialogs.map((dialog) => dialog.id)),
		menus: new Set(contract.menus.map((menu) => menu.id)),
		items,
		rowIcons: new Set((contract.list?.rowIcons ?? []).map((one) => one.kind)),
	};
}

/** check finds what is wrong with a scenario: unknown steps or keys, IDs the contract lacks (it has those of the other UIs alone too: uis). */
export function check(scenario: Scenario, ids: IDs): string[] {
	const problems: string[] = [];
	if (typeof scenario.about !== "string") problems.push("no about");
	if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) return [...problems, "no steps"];
	scenario.steps.forEach((step, index) => {
		let verb: Verb;
		try {
			verb = verbOf(step);
		} catch (error) {
			problems.push(`step ${index}: ${(error as Error).message}`);
			return;
		}
		for (const key of Object.keys(step)) if (key !== verb && !common.includes(key) && !(extras[verb] ?? []).includes(key)) problems.push(`step ${index}: ${verb} takes no "${key}"`);
		const value = (step as unknown as Record<string, unknown>)[verb];
		const known = (set: Set<string>, what: string) => {
			if (typeof value === "string" && !set.has(value)) problems.push(`step ${index}: the contract has no ${what} ${value}`);
		};
		if (verb === "click" || verb === "expectButton") known(ids.buttons, "button");
		if (verb === "fill") known(ids.fields, "field");
		if (verb === "expectDialog" || (verb === "expectNoDialog" && value !== "*")) known(ids.dialogs, "dialog");
		if (verb === "expectMenu") known(ids.menus, "menu");
		if (verb === "pick" || verb === "expectMenuItem") known(ids.items, "menu item");
		if (verb === "expectRowIcon") {
			const icon = (step as { icon?: unknown }).icon;
			if (typeof icon !== "string" || !ids.rowIcons.has(icon)) problems.push(`step ${index}: the contract's rows have no icon ${JSON.stringify(icon)}`);
		}
	});
	return problems;
}
