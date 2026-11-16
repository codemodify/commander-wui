// The header's buttons beside the panes': notes (the workspace's scratchpad,
// live from other clients), compare (the two panes' entries in the compare
// program), download from a URL (a download job into the active pane's
// folder), help (the keymap), request a feature (a mail), settings.

import type { App } from "../app.ts";
import { panes } from "../app.ts";
import type { Place } from "../commanderapi.ts";
import { child } from "../places.ts";
import { failed, tell } from "../dialogs.ts";
import { byId, make, messageOf } from "./dom.ts";
import { displayOf } from "./display.ts";

/** initHeader wires the header's buttons and sets showHelp. */
export function initHeader(app: App): void {
	initNotes(app);
	initDownload(app);
	initHelp(app);
	byId("compare-btn").addEventListener("click", () => void compare(app));
	byId("settings-btn").addEventListener("click", () => app.hooks.showSettings?.());
	byId("request-feature-btn").addEventListener("click", () => {
		const subject = "REQ: new [fix existing] feature: [FEATURE-NAME]";
		const body = "Hey, I like the commander, I would like to suggest to\n\n...\n\n";
		window.location.href = `mailto:codemodify@linux.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
	});
}

// --- notes ---

function initNotes(app: App): void {
	const dialog = byId<HTMLDialogElement>("notes-dialog");
	const text = byId<HTMLTextAreaElement>("notes-text");
	const status = byId("notes-status");
	let timer: ReturnType<typeof setTimeout> | undefined;
	let sent = "";

	const flush = () => {
		clearTimeout(timer);
		const value = text.value;
		if (value === sent) return;
		sent = value;
		status.textContent = "Saving…";
		app.workspace.apply({ setNotes: value })
			.then(() => (status.textContent = "Saved"))
			.catch((error) => (status.textContent = "Error: " + messageOf(error)));
	};

	byId("notes-btn").addEventListener("click", () => {
		text.value = app.workspace.state?.notes ?? "";
		sent = text.value;
		status.textContent = "";
		dialog.showModal();
		setTimeout(() => {
			text.focus();
			text.setSelectionRange(text.value.length, text.value.length);
		}, 0);
	});
	text.addEventListener("input", () => {
		clearTimeout(timer);
		timer = setTimeout(flush, 400);
	});
	byId("notes-close").addEventListener("click", () => {
		flush();
		dialog.close();
	});
	dialog.addEventListener("close", flush);
	window.addEventListener("pagehide", flush);

	// another client's notes come in, unless this person is typing
	app.workspace.listen((changed) => {
		if (!dialog.open || !(changed.whole || changed.notes)) return;
		const notes = app.workspace.state?.notes ?? "";
		if (text.value === notes) {
			sent = notes;
			return;
		}
		if (document.activeElement === text && text.value !== sent) return;
		const at = text.selectionStart;
		text.value = notes;
		sent = notes;
		text.setSelectionRange(Math.min(at, notes.length), Math.min(at, notes.length));
	});
}

// --- compare ---

/** chosen are a pane's places to compare: its selection, else the entry at its cursor (".." is its folder). */
function chosen(app: App, pane: string): Place[] {
	const tab = app.workspace.activeTab(pane);
	if (!tab || tab.kind !== "folder") return [];
	const view = app.views.get(tab.id);
	if (view.selection.size > 0) return [...view.selection].map((name) => child(tab.place, name));
	if (view.cursor === null) return [];
	return [view.cursor === ".." ? tab.place : child(tab.place, view.cursor)];
}

async function compare(app: App): Promise<void> {
	const active = app.workspace.state?.activePane ?? "left";
	const mine = chosen(app, active);
	let places: Place[];
	if (mine.length === 2) places = mine;
	else {
		const [left, right] = panes.map((pane) => chosen(app, pane));
		if (left!.length !== 1 || right!.length !== 1) {
			await tell("info.compareChoose");
			return;
		}
		places = [left![0]!, right![0]!];
	}
	try {
		const kinds = await Promise.all(places.map(async (place) => {
			const entry = await app.api.files.Stat(place);
			return (entry.kind === "link" ? entry.targetKind : entry.kind) === "folder";
		}));
		if (kinds[0] !== kinds[1]) {
			await tell("info.compareKinds");
			return;
		}
		await app.api.desktop.Launch({ kind: "compare", places });
	} catch (error) {
		await failed("Compare", error);
	}
}

// --- download from a URL ---

function initDownload(app: App): void {
	const dialog = byId<HTMLDialogElement>("download-dialog");
	const status = byId("download-status");
	const groups = Array.from(dialog.querySelectorAll<HTMLElement>(".dl-group"));
	// the daemon downloads one file over HTTP(S): no FTP, no mirroring yet
	for (const group of groups) {
		group.querySelector<HTMLElement>(".mirror-row")?.setAttribute("hidden", "");
		group.querySelector<HTMLElement>(".mirror-row")!.style.display = "none";
		const field = group.querySelector<HTMLInputElement>(".dl-url");
		if (field && group.dataset.scheme === "http") field.placeholder = "https://host/path/file";
		if (group.dataset.scheme === "ftp") {
			group.classList.add("disabled");
			group.title = "FTP downloads are not supported by commanderd yet";
			for (const control of Array.from(group.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button"))) control.disabled = true;
		}
	}
	let target: Place | null = null;

	const submit = async (group: HTMLElement) => {
		const field = group.querySelector<HTMLInputElement>(".dl-url")!;
		const url = field.value.trim();
		if (!url) {
			status.textContent = "URL required";
			return;
		}
		if (!/^https?:\/\//i.test(url)) {
			status.textContent = "an http:// or https:// URL";
			return;
		}
		if (!target) return;
		const go = group.querySelector<HTMLButtonElement>(".go-btn");
		if (go) go.disabled = true;
		status.textContent = "Starting…";
		try {
			const job = await app.api.jobs.Start({ kind: "download", url, target });
			dialog.close();
			app.hooks.showJob?.(job);
		} catch (error) {
			status.textContent = messageOf(error);
		} finally {
			if (go) go.disabled = false;
		}
	};

	for (const group of groups) {
		if (group.classList.contains("disabled")) continue;
		group.querySelector<HTMLButtonElement>(".go-btn")?.addEventListener("click", () => void submit(group));
		group.querySelector<HTMLInputElement>(".dl-url")?.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			void submit(group);
		});
	}

	byId("download-btn").addEventListener("click", () => {
		const pane = app.workspace.state?.activePane || "left";
		const tab = app.workspace.activeTab(pane);
		if (!tab || tab.kind !== "folder") {
			void tell("info.downloadNoFolder");
			return;
		}
		if (tab.readOnly) {
			void tell("info.downloadReadOnly");
			return;
		}
		target = tab.place;
		byId("download-target").textContent = displayOf(app.workspace.state, tab.place);
		status.textContent = "";
		for (const field of Array.from(dialog.querySelectorAll<HTMLInputElement>(".dl-url"))) field.value = "";
		dialog.showModal();
		setTimeout(() => dialog.querySelector<HTMLInputElement>(".dl-group:not(.disabled) .dl-url")?.focus(), 0);
	});
}

// --- help ---

/** keymap is the help's table: every key the page takes, the one list the
 * desktop and terminal renderers mirror (their keymaps and bindings follow
 * it). "X then Y" is a key that opens a menu and the letter picked in it. */
export const keymap: [string, [string, string][]][] = [
	["Navigation", [
		["Tab", "switch panes"],
		["Enter", "open file / enter folder"],
		["Backspace", "go up one level"],
		["Alt+Left", "go back"],
		["Alt+Right", "go forward"],
		["Alt+Up", "go up one level"],
		["Ctrl+Left", "open folder in the LEFT from current RIGHT"],
		["Ctrl+Right", "open folder in the RIGHT from current LEFT"],
		["Arrow Up / Down", "move cursor up/down"],
		["PageUp / PageDown", "page up/down"],
		["Home / End", "jump to first / last entry"],
		["printable keys", "type-to-search (jumps cursor to first match)"],
		["Ctrl+H", "folder history"],
		["Ctrl+G then H", "home folder"],
		["Ctrl+G then C", "CD into…"],
	]],
	["Selection", [
		["Insert", "select / unselect current row + move down"],
		["Shift+Arrow Up / Down", "extend the selection by one row"],
		["Shift+PageUp / PageDown", "extend the selection by one page"],
		["Shift+Home / End", "extend the selection to the first / last entry"],
		["Ctrl+A", "select all"],
	]],
	["File operations", [
		["F1", "properties"],
		["F2", "rename selection"],
		["F3", "view file"],
		["F4", "edit file"],
		["F5", "copy files / folders"],
		["F6", "move files / folders"],
		["F7", "create new folder"],
		["F8 / Delete", "delete files / folders"],
		["Space", "compute folder size"],
		["Alt+Shift+Enter", "compute all folders sizes"],
		["Esc", "dismiss current dialog"],
	]],
	["Pane", [
		["Ctrl+F", "filter"],
		["Ctrl+S", "search"],
		["Ctrl+R", "refresh"],
	]],
	["Clipboard", [
		["Ctrl+C", "copy selection to clipboard"],
		["Ctrl+X", "cut selection to clipboard"],
		["Ctrl+V", "paste from clipboard"],
		["Ctrl+Shift+C", "copy in terminal"],
		["Ctrl+Shift+V", "paste in terminal"],
	]],
	["Tabs & windows", [
		["Ctrl+T", "new tab (a browser tab keeps this key)"],
		["Ctrl+W", "close tab (a browser tab keeps this key)"],
		["Ctrl+Shift+T", "open terminal in tab (a browser tab keeps this key)"],
		["Ctrl+Q", "toggle quick-view"],
		["Ctrl+Tab / Ctrl+Shift+Tab", "next / previous tab (a browser tab keeps this key)"],
		["Alt+Shift+Left / Alt+Shift+Right", "move the tab left / right"],
		["Shift+Left / Shift+Right", "move the tab to the other pane"],
		["Ctrl+Shift+Alt+W", "close the other tabs"],
		["Ctrl+Shift+L", "all tabs (the list)"],
		["Shift+F10", "the item's menu (right click)"],
		["Ctrl+Shift+F10", "the tab's menu"],
		["F12", "quit, with a confirmation (the desktop and terminal UIs)"],
	]],
	["Text size", [
		["Ctrl+= / Ctrl+- / Ctrl+0", "interface text larger / smaller / default size (the web and desktop UIs)"],
		["Ctrl+Shift+= / Ctrl+Shift+- / Ctrl+Shift+0", "terminal text larger / smaller / default size, from a terminal too (the web and desktop UIs)"],
	]],
	["Bookmarks & connections", [
		["Ctrl+B", "bookmarks"],
		["Ctrl+B then B", "bookmark the folder"],
		["Ctrl+B then R", "remove the folder's bookmark"],
		["Ctrl+N", "connections (a browser tab keeps this key)"],
	]],
	["Commands (Ctrl+Shift+F, then a letter)", [
		["Ctrl+Shift+F then N", "new file"],
		["Ctrl+Shift+F then C then L", "clone"],
		["Ctrl+Shift+F then C then M", "compare"],
		["Ctrl+Shift+F then C then P", "copy path"],
		["Ctrl+Shift+F then L", "sym-link"],
		["Ctrl+Shift+F then U", "unpack"],
		["Ctrl+Shift+F then P", "pack (a kind of archive, then its name)"],
		["Ctrl+Shift+F then O then W", "open with (editor, system default)"],
		["Ctrl+Shift+F then O then T", "open in terminal; terminal here"],
		["Ctrl+Shift+F then M then S", "stash the selection"],
		["Ctrl+Shift+F then M then V", "the stash"],
		["Ctrl+Shift+F then E", "note; notes"],
		["Ctrl+Shift+F then .", "hidden files on / off"],
		["Ctrl+Shift+F then S then N", "sort by name"],
		["Ctrl+Shift+F then S then T", "sort by time"],
		["Ctrl+Shift+F then S then S", "sort by size"],
		["Ctrl+Shift+F then D", "download a URL"],
		["Ctrl+Shift+F then T", "settings"],
		["Ctrl+Shift+F then H", "help"],
		["Ctrl+Shift+F then K", "capture keys on / off"],
		["Ctrl+Shift+F then R", "leave a terminal tab for the panes"],
		["Ctrl+Shift+F then X", "a terminal: clear scrollback, close, paste full path / name, upload file"],
		["Ctrl+Shift+F then Y", "the quick viewer's syntax colours on / off (while it shows a text)"],
		["Ctrl+Shift+F then R", "the quick viewer's format for reading on / off (JSON, XML; while it shows a text and no terminal has the keys)"],
	]],
	["Operations queue", [
		["F9", "open Ops Q"],
		["F10", "open Sync Jobs"],
		["Alt+R (in Ops Q)", "run every queued operation"],
	]],
	["Dialogs", [
		["Enter", "confirm the field (the path, a question's answer)"],
	]],
	["Terminal UI", [
		["—", "Ctrl+H, Ctrl+Tab and the Ctrl+Shift keys need a terminal with the extended key protocol (foot, kitty, WezTerm, Ghostty…); elsewhere Ctrl+H reads as Backspace and Ctrl+Tab as Tab"],
	]],
];

/** keyCell writes a key column: each "+"-joined key in a <kbd>, "/" an alternative, other words as text. */
function keyCell(keys: string): HTMLTableCellElement {
	const cell = make("td", { className: "key" });
	for (const part of keys.split(/(\s+\/\s+|\s+)/)) {
		if (!part) continue;
		if (part.includes("+") && !part.includes(" ")) {
			part.split("+").forEach((segment, index) => {
				if (index > 0) cell.append("+");
				cell.appendChild(make("kbd", { text: segment }));
			});
		} else if (/^[A-Z][a-z]+\d*$|^F\d{1,2}$|^[A-Z]$|^\d+$|^[.,]$/.test(part)) {
			cell.appendChild(make("kbd", { text: part }));
		} else {
			cell.append(part);
		}
	}
	return cell;
}

function initHelp(app: App): void {
	const dialog = byId<HTMLDialogElement>("help-dialog");
	const table = byId("help-shortcuts-table");
	const rows: HTMLElement[] = [];
	for (const [section, keys] of keymap) {
		const title = make("td", { text: section });
		title.colSpan = 2;
		rows.push(make("tr", { className: "section" }, title));
		for (const [key, what] of keys) rows.push(make("tr", {}, keyCell(key), make("td", { className: "desc", text: what })));
	}
	table.replaceChildren(...rows);
	app.hooks.showHelp = () => {
		if (!dialog.open) dialog.showModal();
	};
	byId("help-btn").addEventListener("click", () => app.hooks.showHelp?.());
}
