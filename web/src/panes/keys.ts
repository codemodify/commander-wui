// The page's one keydown dispatcher, as the old UI's keymap: the pane's
// keys, the F-keys, the Ctrl combinations; the features' keys call their
// hooks. It listens in the capture phase and, while the page captures the
// keys (the header's toggle), takes every key it sees from the browser.
// Keys pass through while a dialog is open, while a text field has the
// focus, and while a terminal has it in a pane showing a terminal; with
// the capture off, the browser keeps its shortcuts (Ctrl, Alt, Meta
// combinations and F-keys) and the panes keep the plain keys.

import { other, type PaneID } from "../app.ts";
import type { Actions } from "./actions.ts";
import type { Chrome } from "./chrome.ts";
import { hideMenu, menuOpen } from "./menu.ts";
import type { Shared } from "./shared.ts";

/** PageRows is how far PageUp and PageDown move the cursor. */
const PageRows = 10;

export function wireKeys(shared: Shared, actions: Actions, chrome: (pane: PaneID) => Chrome): void {
	const app = shared.app;
	document.addEventListener("keydown", (event) => {
		if (document.querySelector("dialog[open]")) return;
		const target = event.target as HTMLElement | null;
		const active = shared.activePane();
		const showsTerminal = app.workspace.activeTab(active)?.kind === "terminal";
		if (target?.closest?.(".term-host, .term-wrap")) {
			// the terminal's own keys, unless the active pane shows files: then the keys are the panes'
			if (showsTerminal) return;
			target.blur();
		} else if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
			return;
		}
		const browsers = event.ctrlKey || event.altKey || event.metaKey || /^F\d{1,2}$/.test(event.key);
		if (!app.keysCaptured() && browsers) return;
		if (app.keysCaptured()) {
			event.preventDefault();
			event.stopPropagation();
		}
		handle(event, active);
	}, true);

	function handle(event: KeyboardEvent, id: PaneID): void {
		const pane = shared.pane(id);
		const key = event.key;
		const lower = key.toLowerCase();
		const ctrl = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
		const ctrlShift = event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
		const alt = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
		const plain = !event.ctrlKey && !event.altKey && !event.metaKey;

		if (key === "Escape") {
			if (menuOpen()) return hideMenu();
			if (shared.pane("left").cancelOverlay() || shared.pane("right").cancelOverlay()) return;
			if (app.hooks.closeViewer?.(other(id)) || app.hooks.closeViewer?.(id)) return;
			return;
		}
		if (ctrl && lower === "t") return void actions.newTab(id);
		if (ctrl && lower === "w") {
			const tab = app.workspace.activeTab(id);
			if (tab) actions.closeTab(tab.id);
			return;
		}
		if (ctrlShift && lower === "t") return actions.terminalTab(id);
		if (ctrl && lower === "a") return pane.selectAll();
		if (ctrl && lower === "c") return actions.clipboard(id, false);
		if (ctrl && lower === "x") return actions.clipboard(id, true);
		if (ctrl && lower === "v") return void actions.paste(id);
		if (ctrl && lower === "q") return actions.view(id);
		if (ctrl && lower === "f") return chrome(id).toggleFilter();
		if (ctrl && lower === "r") return pane.refresh();
		if (ctrl && (key === "ArrowLeft" || key === "ArrowRight")) return actions.openIn(id, key === "ArrowLeft" ? "left" : "right");
		if (alt && key === "ArrowLeft") return actions.back(id);
		if (alt && key === "ArrowRight") return actions.forward(id);
		if (alt && key === "ArrowUp") return actions.up(id);
		if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && key === "Enter") return void pane.computeAll();

		if (app.workspace.activeTab(id)?.kind === "terminal") {
			// a pane showing a terminal: typing goes to it
			if (key.length === 1 && plain) app.hooks.focusTerminal?.(id);
			else if (key === "Tab" && plain) shared.activate(other(id));
			return;
		}
		// type-to-search: a printable key alone (Shift aside), not Space
		if (key.length === 1 && key !== " " && plain) return pane.typeSearch(key);

		const shift = event.shiftKey && plain;
		switch (key) {
			case "Tab":
				if (plain) shared.activate(other(id));
				return;
			case "Enter":
				if (plain && !event.shiftKey) void actions.open(id, pane.cursorItem());
				return;
			case "Backspace":
				if (plain) actions.up(id);
				return;
			case " ": {
				const item = pane.cursorItem();
				if (item?.folder) void pane.computeSize(item);
				return;
			}
			case "Insert": {
				// Total Commander's: select the row and go on
				const view = pane.view();
				const item = pane.cursorItem();
				if (view && item && !item.parent) {
					if (view.selection.has(item.key)) view.selection.delete(item.key);
					else view.selection.add(item.key);
				}
				return pane.moveCursor(1);
			}
			case "ArrowDown":
				return pane.moveCursor(1, shift);
			case "ArrowUp":
				return pane.moveCursor(-1, shift);
			case "PageDown":
				return pane.moveCursor(PageRows, shift);
			case "PageUp":
				return pane.moveCursor(-PageRows, shift);
			case "Home":
				return pane.cursorTo(0, shift);
			case "End":
				return pane.cursorTo(pane.rows.length - 1, shift);
			case "F1":
				return void actions.properties(id);
			case "F2":
				return void actions.rename(id);
			case "F3":
				return actions.view(id);
			case "F4":
				return actions.edit(id);
			case "F5":
				return void actions.transfer(id, "copy");
			case "F6":
				return void actions.transfer(id, "move");
			case "F7":
				return void actions.make(id, "folder");
			case "F8":
			case "Delete":
				return void actions.remove(id, pane.targets());
			case "F9":
				return app.hooks.showJobs?.();
			case "F10":
				return app.hooks.showPairings?.();
		}
	}
}
