// The page's keys as data: the chords the one dispatcher (keys.ts) binds,
// what each does, and the letter menus Ctrl+B, Ctrl+G and Ctrl+Shift+F
// open. The help (header.ts's keymap) lists the same keys with the same
// meaning; keytable.test.ts holds the two equal. No DOM.

/** Action is what a bound chord does; keys.ts gives each its handler. */
export type Action =
	// navigation
	| "switchPane" | "open" | "up" | "back" | "forward" | "openInLeft" | "openInRight"
	| "cursorUp" | "cursorDown" | "pageUp" | "pageDown" | "first" | "last" | "history"
	// selection
	| "toggleSelect" | "extendUp" | "extendDown" | "extendPageUp" | "extendPageDown" | "extendFirst" | "extendLast" | "selectAll"
	// file operations
	| "properties" | "rename" | "view" | "edit" | "copy" | "move" | "mkdir" | "delete" | "size" | "sizeAll" | "escape"
	// the pane
	| "filter" | "search" | "refresh"
	// the clipboard
	| "clipCopy" | "clipCut" | "paste"
	// tabs
	| "newTab" | "closeTab" | "terminalTab" | "quickView" | "nextTab" | "previousTab" | "tabLeft" | "tabRight"
	| "toLeftPane" | "toRightPane" | "closeOthers" | "allTabs" | "itemMenu" | "tabMenu"
	// connections, jobs
	| "connections" | "jobs" | "pairings"
	// the text sizes: the interface's, the terminals'
	| "textLarger" | "textSmaller" | "textDefault" | "terminalTextLarger" | "terminalTextSmaller" | "terminalTextDefault"
	// a letter menu: the chord's in letterMenus
	| "letterMenu";

/**
 * bindings are every chord the dispatcher takes, as chordOf writes them,
 * and what it does. Besides them it takes the printable keys (type-to-search;
 * a letter in a letter menu).
 */
export const bindings: Readonly<Record<string, Action>> = {
	"Tab": "switchPane",
	"Enter": "open",
	"Backspace": "up",
	"Alt+ArrowLeft": "back",
	"Alt+ArrowRight": "forward",
	"Alt+ArrowUp": "up",
	"Ctrl+ArrowLeft": "openInLeft",
	"Ctrl+ArrowRight": "openInRight",
	"ArrowUp": "cursorUp",
	"ArrowDown": "cursorDown",
	"PageUp": "pageUp",
	"PageDown": "pageDown",
	"Home": "first",
	"End": "last",
	"Ctrl+H": "history",
	"Ctrl+G": "letterMenu",

	"Insert": "toggleSelect",
	"Shift+ArrowUp": "extendUp",
	"Shift+ArrowDown": "extendDown",
	"Shift+PageUp": "extendPageUp",
	"Shift+PageDown": "extendPageDown",
	"Shift+Home": "extendFirst",
	"Shift+End": "extendLast",
	"Ctrl+A": "selectAll",

	"F1": "properties",
	"F2": "rename",
	"F3": "view",
	"F4": "edit",
	"F5": "copy",
	"F6": "move",
	"F7": "mkdir",
	"F8": "delete",
	"Delete": "delete",
	"Space": "size",
	"Shift+Alt+Enter": "sizeAll",
	"Escape": "escape",

	"Ctrl+F": "filter",
	"Ctrl+S": "search",
	"Ctrl+R": "refresh",

	"Ctrl+C": "clipCopy",
	"Ctrl+X": "clipCut",
	"Ctrl+V": "paste",

	"Ctrl+T": "newTab",
	"Ctrl+W": "closeTab",
	"Ctrl+Shift+T": "terminalTab",
	"Ctrl+Q": "quickView",
	"Ctrl+Tab": "nextTab",
	"Ctrl+Shift+Tab": "previousTab",
	"Shift+Alt+ArrowLeft": "tabLeft",
	"Shift+Alt+ArrowRight": "tabRight",
	"Shift+ArrowLeft": "toLeftPane",
	"Shift+ArrowRight": "toRightPane",
	"Ctrl+Shift+Alt+W": "closeOthers",
	"Ctrl+Shift+L": "allTabs",
	"Shift+F10": "itemMenu",
	"Ctrl+Shift+F10": "tabMenu",

	"Ctrl+B": "letterMenu",
	"Ctrl+N": "connections",
	"Ctrl+Shift+F": "letterMenu",

	"F9": "jobs",
	"F10": "pairings",

	"Ctrl+=": "textLarger",
	"Ctrl+-": "textSmaller",
	"Ctrl+0": "textDefault",
	"Ctrl+Shift+=": "terminalTextLarger",
	"Ctrl+Shift+-": "terminalTextSmaller",
	"Ctrl+Shift+0": "terminalTextDefault",
};

/**
 * bindingUIs are the bindings only some UIs take, and which: the text sizes
 * are the web's and the desktop's (a terminal UI's text is the terminal
 * emulator's, sized there).
 */
export const bindingUIs: Readonly<Record<string, readonly string[]>> = {
	"Ctrl+=": ["web", "desktop"],
	"Ctrl+-": ["web", "desktop"],
	"Ctrl+0": ["web", "desktop"],
	"Ctrl+Shift+=": ["web", "desktop"],
	"Ctrl+Shift+-": ["web", "desktop"],
	"Ctrl+Shift+0": ["web", "desktop"],
};

/**
 * filesOnly are the actions that act on a pane's list: a pane showing a
 * terminal takes none of them (a printable key there gives the terminal the
 * keyboard).
 */
export const filesOnly: ReadonlySet<Action> = new Set<Action>([
	"open", "up", "back", "forward", "openInLeft", "openInRight", "cursorUp", "cursorDown", "pageUp", "pageDown",
	"first", "last", "history", "toggleSelect", "extendUp", "extendDown", "extendPageUp", "extendPageDown",
	"extendFirst", "extendLast", "selectAll", "properties", "rename", "view", "edit", "copy", "move", "mkdir",
	"delete", "size", "sizeAll", "filter", "search", "refresh", "clipCopy", "clipCut", "paste", "quickView", "itemMenu",
]);

/** inTerminal are the chords commander takes from a terminal that has the keyboard (its other keys are the program's). */
export const inTerminal: ReadonlySet<string> = new Set(["Ctrl+Shift+F", "Ctrl+Shift+=", "Ctrl+Shift+-", "Ctrl+Shift+0"]);

/**
 * boundElsewhere are the help's keys the dispatcher leaves to others, and
 * who takes them.
 */
export const boundElsewhere: Readonly<Record<string, string>> = {
	"Ctrl+Shift+C": "a terminal's (features/terminals.ts)",
	"Ctrl+Shift+V": "a terminal's (features/terminals.ts)",
	"Alt+R": "the Ops Q dialog's (features/jobs.ts)",
};

/** notInWeb are the help's keys the web page does not bind: F12 quits the desktop and terminal UIs; a page cannot close. */
export const notInWeb: ReadonlySet<string> = new Set(["F12"]);

/** MenuAction is what a letter menu's item does; keys.ts and chrome.ts give each its handler. */
export type MenuAction =
	| "bookmarkFolder" | "unbookmarkFolder"
	| "home" | "cdInto"
	| "newFile" | "clone" | "compare" | "copyPath" | "symlink" | "unpack" | "pack" | "openWith" | "openInTerminal"
	| "stash" | "showStash" | "note" | "hidden" | "sortName" | "sortTime" | "sortSize" | "download"
	| "settings" | "help" | "captureKeys" | "leaveTerminal" | "terminalMenu" | "viewerColours" | "viewerFormat";

/** LetterItem is a letter menu's item: its letter, its label, its icon, and what it does or the submenu it opens (a submenu's item has an id). */
export interface LetterItem {
	key: string;
	label: string;
	icon?: string;
	action?: MenuAction;
	id?: string;
	children?: LetterItem[];
}

/** letterMenus are the menus a chord opens at the active pane, by chord ("X then Y" in the help). */
export const letterMenus: Readonly<Record<string, readonly LetterItem[]>> = {
	"Ctrl+B": [
		{ key: "B", label: "bookmark the folder", icon: "icon-folder-new", action: "bookmarkFolder" },
		{ key: "R", label: "remove the folder's bookmark", icon: "icon-trash", action: "unbookmarkFolder" },
	],
	"Ctrl+G": [
		{ key: "H", label: "home folder", icon: "icon-home", action: "home" },
		{ key: "C", label: "CD into…", icon: "icon-folder", action: "cdInto" },
	],
	"Ctrl+Shift+F": [
		{ key: "N", label: "new file", icon: "icon-file-new", action: "newFile" },
		{
			key: "C", label: "copy", id: "copyGroup", children: [
				{ key: "L", label: "clone", icon: "icon-clone", action: "clone" },
				{ key: "M", label: "compare", icon: "icon-compare", action: "compare" },
				{ key: "P", label: "copy path", icon: "icon-copy", action: "copyPath" },
			],
		},
		{ key: "L", label: "sym-link", icon: "icon-link", action: "symlink" },
		{ key: "U", label: "unpack", icon: "icon-unpack", action: "unpack" },
		{ key: "P", label: "pack…", icon: "icon-pack", action: "pack" },
		{
			key: "O", label: "open", id: "openGroup", children: [
				{ key: "W", label: "open with…", icon: "icon-gear", action: "openWith" },
				{ key: "T", label: "open in terminal", icon: "icon-terminal", action: "openInTerminal" },
			],
		},
		{
			key: "M", label: "stash", id: "stashGroup", children: [
				{ key: "S", label: "stash the selection", icon: "icon-stash", action: "stash" },
				{ key: "V", label: "the stash", icon: "icon-stash", action: "showStash" },
			],
		},
		{ key: "E", label: "note the selection", icon: "icon-form-edit", action: "note" },
		{ key: ".", label: "hidden files", icon: "icon-eye-off", action: "hidden" },
		{
			key: "S", label: "sort", id: "sortGroup", children: [
				{ key: "N", label: "by name", action: "sortName" },
				{ key: "T", label: "by time", action: "sortTime" },
				{ key: "S", label: "by size", action: "sortSize" },
			],
		},
		{ key: "D", label: "download a URL", icon: "icon-download", action: "download" },
		{ key: "T", label: "settings", icon: "icon-gear", action: "settings" },
		{ key: "H", label: "help", icon: "icon-info", action: "help" },
		{ key: "K", label: "capture keys", icon: "icon-keyboard", action: "captureKeys" },
		{ key: "R", label: "leave the terminal for the panes", icon: "icon-arrow-right", action: "leaveTerminal" },
		{ key: "X", label: "the terminal…", icon: "icon-terminal", action: "terminalMenu" },
		// the quick viewer's toggles (the owner, 2026-11-15), active while it shows a text; R shares
		// its letter with leaving a terminal, which is active only while a terminal has the keys:
		// the letter picks the first of them not dimmed
		{ key: "Y", label: "syntax colours in the quick viewer", icon: "icon-palette", action: "viewerColours" },
		{ key: "R", label: "format for reading in the quick viewer", icon: "icon-indent", action: "viewerFormat" },
	],
};

/**
 * sharedLetters are the letters two items of a letter menu share, by chord,
 * each pair's actions: never active together in practice (the owner,
 * 2026-11-15: R leaves a terminal while a terminal has the keys, and is the
 * quick viewer's format for reading otherwise); the first not dimmed is
 * picked. Every other letter is one item's.
 */
export const sharedLetters: Readonly<Record<string, Readonly<Record<string, readonly MenuAction[]>>>> = {
	"Ctrl+Shift+F": { R: ["leaveTerminal", "viewerFormat"] },
};

/** KeyEvent is what chordOf reads of a KeyboardEvent. */
export interface KeyEvent {
	key: string;
	code: string;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	metaKey: boolean;
}

/**
 * byCode are the keys a chord with Ctrl names by where they are, not by what
 * Shift makes of them: Ctrl+Shift+= is not "Ctrl+Shift++" on a US layout, nor
 * Ctrl+Shift+0 "Ctrl+Shift+)"; the keypad's + and - are = and -.
 */
const byCode: Readonly<Record<string, string>> = { Equal: "=", Minus: "-", Digit0: "0", NumpadAdd: "=", NumpadSubtract: "-", Numpad0: "0" };

/**
 * chordOf writes a key event as the bindings name it: the modifiers in the
 * order Ctrl, Shift, Alt, Meta, then the key (a letter by its place on the
 * keyboard, upper case, whatever Alt or Shift made of it; " " as Space;
 * =, - and 0 with Ctrl by byCode).
 */
export function chordOf(event: KeyEvent): string {
	let key = event.key;
	if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
	else if (event.ctrlKey && byCode[event.code]) key = byCode[event.code]!;
	else if (key === " ") key = "Space";
	else if (key.length === 1) key = key.toUpperCase();
	const parts: string[] = [];
	if (event.ctrlKey) parts.push("Ctrl");
	if (event.shiftKey) parts.push("Shift");
	if (event.altKey) parts.push("Alt");
	if (event.metaKey) parts.push("Meta");
	parts.push(key);
	return parts.join("+");
}

/** printable tells whether a key event types a character (Shift aside): type-to-search's, a letter menu's. */
export function printable(event: KeyEvent): boolean {
	return event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.altKey && !event.metaKey;
}
