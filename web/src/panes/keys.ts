// The page's one keydown dispatcher: a key event is a chord (keytable.ts's
// chordOf), the chord an action (keytable.ts's bindings, the help's list),
// the action a handler here; a printable key is type-to-search's, or the
// letter of the letter menu showing; while a menu shows, the arrows, Home,
// End and Enter are its cursor's (menu.ts's menuKey). It listens in the capture phase and,
// while the page captures the keys (the header's toggle), takes every key
// it sees from the browser. Keys pass through while a dialog is open, while
// a text field has the focus, and while a terminal has it in a pane showing
// a terminal (but Ctrl+Shift+F, and the keys of the menu it opens); with
// the capture off, the browser keeps its shortcuts (Ctrl, Alt, Meta
// combinations and F-keys) and the panes keep the plain keys.

import { other, type PaneID } from "../app.ts";
import type { Place } from "../commanderapi.ts";
import * as places from "../places.ts";
import type { Actions } from "./actions.ts";
import type { Chrome } from "./chrome.ts";
import { bindings, chordOf, filesOnly, inTerminal, letterMenus, printable, type Action, type LetterItem, type MenuAction } from "./keytable.ts";
import { hideMenu, menuChord, menuHasLetters, menuKey, menuLetter, menuOpen, separator, showMenu, type MenuItem } from "./menu.ts";
import { apply, type Shared } from "./shared.ts";
import { letterItemID, menuItems, rightAction } from "../uitable.ts";
import { webRenderer } from "../features/themes.ts";
import { stepTextSize, terminalTextSizeKey, textSizeKey, textSizeOf, textSizeSetting } from "../features/textsize.ts";

/** PageRows is how far PageUp and PageDown move the cursor. */
const PageRows = 10;

/** inTerminalHost tells whether an element is (in) a terminal. */
function inTerminalHost(element: Element | null): boolean {
	return !!element?.closest?.(".term-host, .term-wrap");
}

export function wireKeys(shared: Shared, actions: Actions, chrome: (pane: PaneID) => Chrome): void {
	const app = shared.app;
	const showsTerminal = (id: PaneID) => app.workspace.activeTab(id)?.kind === "terminal";

	document.addEventListener("keydown", (event) => {
		if (document.querySelector("dialog[open]")) return;
		const target = event.target as HTMLElement | null;
		const active = shared.activePane();
		const chord = chordOf(event);
		// a letter menu showing takes the printable keys, from a terminal too
		const letter = printable(event) && menuHasLetters();
		// a menu showing takes its cursor's keys, from a terminal too
		const inMenu = menuOpen() && menuChord(chord);
		// a quick viewer with the focus takes its keys (scrolling, F, S, Escape, Tab)
		if (!letter && !inMenu && target?.closest?.(".quick-viewer") && app.hooks.viewerKey?.(event, chord, target)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (inTerminalHost(target)) {
			// the terminal's own keys, unless the active pane shows files: then the keys are the panes'
			if (showsTerminal(active) && !letter && !inMenu && !inTerminal.has(chord) && !(chord === "Escape" && menuOpen())) return;
			if (!showsTerminal(active)) target!.blur();
		} else if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
			return;
		}
		const browsers = event.ctrlKey || event.altKey || event.metaKey || /^F\d{1,2}$/.test(event.key);
		if (!app.keysCaptured() && browsers) return;
		if (app.keysCaptured() || letter || inMenu || inTerminalHost(target)) {
			event.preventDefault();
			event.stopPropagation();
		}
		if (letter) return menuLetter(event.key);
		if (inMenu) return void menuKey(chord);
		if (printable(event) || (chord === "Space" && showsTerminal(active))) {
			// type-to-search; a pane showing a terminal gives it the keyboard
			if (showsTerminal(active)) app.hooks.focusTerminal?.(active);
			else if (printable(event)) shared.pane(active).typeSearch(event.key);
			return;
		}
		const action = bindings[chord];
		if (!action || (filesOnly.has(action) && showsTerminal(active))) return;
		handlers[action](active, chord);
	}, true);

	/** spot is where a menu opened from the keyboard shows: under the cursor's row, else at the pane's top left. */
	const spot = (id: PaneID): { x: number; y: number } => {
		const pane = shared.pane(id);
		const host = showsTerminal(id) ? pane.el.terminal : pane.el.list;
		const area = host.getBoundingClientRect();
		const row = showsTerminal(id) ? null : pane.el.list.querySelector(".row.cursor")?.getBoundingClientRect();
		if (row && row.bottom > area.top && row.bottom < area.bottom) return { x: row.left + 40, y: row.bottom };
		return { x: area.left + 24, y: area.top + 8 };
	};

	const tabID = (id: PaneID) => app.workspace.activeTab(id)?.id;

	/** textSize steps a text size setting (features/textsize.ts): every page and window showing the workspace follows it. */
	const textSize = (key: string, step: -1 | 0 | 1) => {
		const now = textSizeOf(app.workspace.state?.settings?.[key]);
		const next = stepTextSize(now, step);
		if (next !== now) void apply(app, "set the text size", { setSetting: { key, value: textSizeSetting(next) } });
	};

	const handlers: Record<Action, (id: PaneID, chord: string) => void> = {
		// a quick viewer over the other pane takes its place in the focus order
		switchPane: (id) => {
			if (!app.hooks.focusViewer?.(other(id))) shared.activate(other(id));
		},
		open: (id) => void actions.open(id, shared.pane(id).cursorItem()),
		up: (id) => actions.up(id),
		back: (id) => actions.back(id),
		forward: (id) => actions.forward(id),
		openInLeft: (id) => actions.openIn(id, "left"),
		openInRight: (id) => actions.openIn(id, "right"),
		cursorUp: (id) => shared.pane(id).moveCursor(-1),
		cursorDown: (id) => shared.pane(id).moveCursor(1),
		pageUp: (id) => shared.pane(id).moveCursor(-PageRows),
		pageDown: (id) => shared.pane(id).moveCursor(PageRows),
		first: (id) => shared.pane(id).cursorTo(0),
		last: (id) => shared.pane(id).cursorTo(shared.pane(id).rows.length - 1),
		history: (id) => chrome(id).historyMenu(),

		toggleSelect: (id) => {
			// Total Commander's: select the row and go on
			const pane = shared.pane(id);
			const view = pane.view();
			const item = pane.cursorItem();
			if (view && item && !item.parent) {
				if (view.selection.has(item.key)) view.selection.delete(item.key);
				else view.selection.add(item.key);
			}
			pane.moveCursor(1);
		},
		extendUp: (id) => shared.pane(id).moveCursor(-1, true),
		extendDown: (id) => shared.pane(id).moveCursor(1, true),
		extendPageUp: (id) => shared.pane(id).moveCursor(-PageRows, true),
		extendPageDown: (id) => shared.pane(id).moveCursor(PageRows, true),
		extendFirst: (id) => shared.pane(id).cursorTo(0, true),
		extendLast: (id) => shared.pane(id).cursorTo(shared.pane(id).rows.length - 1, true),
		selectAll: (id) => shared.pane(id).selectAll(),

		properties: (id) => void actions.properties(id),
		rename: (id) => void actions.rename(id),
		view: (id) => actions.view(id),
		edit: (id) => actions.edit(id),
		copy: (id) => void actions.transfer(id, "copy"),
		move: (id) => void actions.transfer(id, "move"),
		mkdir: (id) => void actions.make(id, "folder"),
		delete: (id) => void actions.remove(id, shared.pane(id).targets()),
		size: (id) => {
			const item = shared.pane(id).cursorItem();
			if (item?.folder) void shared.pane(id).computeSize(item);
		},
		sizeAll: (id) => void shared.pane(id).computeAll(),
		escape: (id) => {
			// a menu, else the panes' overlay (a search, sizes), else a quick viewer
			if (menuOpen()) return hideMenu();
			if (shared.pane("left").cancelOverlay() || shared.pane("right").cancelOverlay()) return;
			if (!app.hooks.closeViewer?.(other(id))) app.hooks.closeViewer?.(id);
		},

		filter: (id) => chrome(id).toggleFilter(),
		search: (id) => chrome(id).toggleSearch(),
		refresh: (id) => shared.pane(id).refresh(),

		clipCopy: (id) => actions.clipboard(id, false),
		clipCut: (id) => actions.clipboard(id, true),
		paste: (id) => void actions.paste(id),

		newTab: (id) => void actions.newTab(id),
		closeTab: (id) => {
			const tab = tabID(id);
			if (tab) actions.closeTab(tab);
		},
		terminalTab: (id) => actions.terminalTab(id),
		quickView: (id) => actions.view(id),
		nextTab: (id) => actions.cycleTab(id, 1),
		previousTab: (id) => actions.cycleTab(id, -1),
		tabLeft: (id) => actions.shiftTab(id, -1),
		tabRight: (id) => actions.shiftTab(id, 1),
		toLeftPane: (id) => actions.tabToPane(id, "left"),
		toRightPane: (id) => actions.tabToPane(id, "right"),
		closeOthers: (id) => {
			const tab = tabID(id);
			if (tab) actions.closeOthers(id, tab);
		},
		allTabs: (id) => chrome(id).allTabs(),
		itemMenu: (id) => {
			// the cursor's row's menu (the folder's on ".."), at the row
			const pane = shared.pane(id);
			pane.reveal(pane.cursorIndex());
			pane.paint();
			const row = pane.el.list.querySelector(".row.cursor") ?? pane.el.list;
			const rect = row.getBoundingClientRect();
			const item = pane.cursorItem();
			if (item && !item.parent) actions.rowMenu(id, item, rect.left + 40, rect.bottom);
			else actions.folderMenu(id, rect.left + 40, rect.bottom);
		},
		tabMenu: (id) => chrome(id).tabMenu(),

		connections: (id) => app.hooks.showConnections?.(id, shared.pane(id).el.connections),
		jobs: () => app.hooks.showJobs?.(),
		pairings: () => app.hooks.showPairings?.(),
		textLarger: () => textSize(textSizeKey(webRenderer), 1),
		textSmaller: () => textSize(textSizeKey(webRenderer), -1),
		textDefault: () => textSize(textSizeKey(webRenderer), 0),
		terminalTextLarger: () => textSize(terminalTextSizeKey(webRenderer), 1),
		terminalTextSmaller: () => textSize(terminalTextSizeKey(webRenderer), -1),
		terminalTextDefault: () => textSize(terminalTextSizeKey(webRenderer), 0),

		letterMenu: (id, chord) => {
			if (chord === "Ctrl+B") return chrome(id).bookmarksMenu();
			const does = menuActions(id);
			const build = (items: readonly LetterItem[]): MenuItem[] =>
				items.map((item) => {
					const id = letterItemID(chord, item);
					if (!item.children) return { id, icon: item.icon, ...does[item.action as Exclude<MenuAction, OnBookmarks>], key: item.key, label: item.label };
					const children = build(item.children);
					return { id, key: item.key, label: item.label, children, disabled: children.every((child) => child.disabled) };
				});
			const at = spot(id);
			showMenu(at.x, at.y, build(letterMenus[chord] ?? []));
		},
	};

	type OnBookmarks = "bookmarkFolder" | "unbookmarkFolder";

	/** menuActions are what the letter menus' items do in a pane, as it is now (the bookmarks' are the chrome's). */
	function menuActions(id: PaneID): Record<Exclude<MenuAction, OnBookmarks>, MenuItem> {
		const pane = shared.pane(id);
		const tab = pane.folderTab();
		const folder = pane.folder();
		const writable = !!folder && !pane.readOnly();
		const targets = pane.targets();
		const view = pane.view();
		const selected = view && view.selection.size > 0 ? targets : [];
		const terminalHasKeys = inTerminalHost(document.activeElement);
		const sort = (column: string): MenuItem => {
			const current = tab?.sort.column || "name";
			return {
				disabled: !tab,
				subtitle: current === column ? (tab?.sort.descending ? "▼" : "▲") : undefined,
				run: () => tab && void apply(app, "Sort", { setTab: { tab: tab.id, sort: { column, descending: current === column && !tab.sort.descending } } }),
			};
		};
		const click = (element: string) => () => document.getElementById(element)?.click();
		return {
			home: { disabled: !tab, run: () => void actions.home(id) },
			cdInto: { disabled: !tab, run: () => void chrome(id).cdInto() },
			newFile: { disabled: !writable, run: () => void actions.make(id, "file") },
			clone: { disabled: !writable || targets.length === 0, run: () => void actions.clone(id) },
			compare: { disabled: !folder || targets.length > 2, run: () => actions.compare(id) },
			copyPath: { disabled: !folder, run: () => void actions.copyPaths(id) },
			symlink: { disabled: !writable || targets.length === 0, run: () => void actions.symlink(id) },
			unpack: {
				disabled: !(targets.length === 1 && actions.unpackable(id, targets[0])),
				run: () => actions.unpack(id, targets[0]!),
			},
			pack: {
				disabled: !writable || targets.length === 0 || !actions.packable(),
				run: () => {
					const at = spot(id);
					showMenu(at.x, at.y, actions.packMenu(id, targets));
				},
			},
			openWith: {
				disabled: targets.length === 0 || targets.some((item) => item.folder),
				run: () => {
					const at = spot(id);
					showMenu(at.x, at.y, actions.openWith(id, targets));
				},
			},
			openInTerminal: { disabled: !folder, run: () => actions.openInTerminal(id) },
			stash: { disabled: targets.length === 0, run: () => actions.stash(id) },
			showStash: { run: () => stashMenu(id) },
			note: {
				subtitle: selected.length ? `${selected.length} selected` : "none: the notes",
				run: async () => {
					if (selected.length && !(await actions.note(selected.map((item) => actions.pathText(id, item)).join("\n")))) return;
					click("notes-btn")();
				},
			},
			hidden: {
				icon: tab?.showHidden ? "icon-eye" : "icon-eye-off", disabled: !tab, subtitle: tab?.showHidden ? "shown" : "hidden",
				run: () => tab && void apply(app, "Hidden files", { setTab: { tab: tab.id, showHidden: !tab.showHidden } }),
			},
			sortName: sort("name"),
			sortTime: sort("mtime"),
			sortSize: sort("size"),
			download: { disabled: !writable, run: click("download-btn") },
			settings: { run: () => app.hooks.showSettings?.() },
			trash: { run: () => app.hooks.showTrash?.() },
			help: { run: () => app.hooks.showHelp?.() },
			captureKeys: { subtitle: app.keysCaptured() ? "on" : "off", run: click("capture-keys-btn") },
			leaveTerminal: {
				icon: "icon-arrow-" + (id === "left" ? "right" : "left"), disabled: !terminalHasKeys,
				run: () => {
					(document.activeElement as HTMLElement | null)?.blur?.();
					app.hooks.focusPane?.(other(id));
				},
			},
			terminalMenu: {
				disabled: !showsTerminal(id),
				run: () => {
					const there = shared.pane(other(id));
					const dropped: Place[] = there.targets().map((item) => there.placeOf(item));
					const at = spot(id);
					app.hooks.terminalMenu?.(id, at.x, at.y, dropped);
				},
			},
		};
	}

	/** stashMenu lists the stash: an entry picked is shown in the pane (its folder, the cursor on it); × takes it out; clear the stash empties it. */
	function stashMenu(id: PaneID): void {
		const stash = app.workspace.state?.stash ?? [];
		const clear = menuItems<"stash", MenuItem>("stash", {
			clear: { disabled: stash.length === 0, run: () => void apply(app, "Stash", { clearStash: true }) },
		}, separator);
		const items: MenuItem[] = stash.map((place) => ({
			id: "stash.entry",
			label: places.base(place),
			subtitle: places.archivePath(place),
			icon: "icon-file",
			run: () => {
				const up = places.parent(place);
				if (!up) return;
				const tab = shared.pane(id).folderTab();
				if (!tab) return void actions.newTab(id, up);
				shared.pane(id).expect(tab.id, up, places.base(place));
				actions.navigate(id, up);
			},
			right: [{ ...rightAction("stash.list.remove"), run: () => void apply(app, "Stash", { removeStash: [place] }) }],
		}));
		if (items.length === 0) items.push({ label: "(the stash is empty)", disabled: true });
		const at = spot(id);
		showMenu(at.x, at.y, [...clear, separator, ...items]);
	}
}
