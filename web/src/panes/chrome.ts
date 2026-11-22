// A pane's chrome: the tab strip, the path row, the toolbar, the filter
// and search rows, the bookmarks and connections buttons, and the list's
// mouse: clicks, menus, dragging entries out and dropping them in.

import { other, type PaneID } from "../app.ts";
import type { Place, Tab } from "../commanderapi.ts";
import { failed, inputFor } from "../dialogs.ts";
import * as places from "../places.ts";
import type { Actions } from "./actions.ts";
import { tabTitle } from "./format.ts";
import { letterMenus, type MenuAction } from "./keytable.ts";
import { buttons, letterItemID, menuItems, rightAction, say, toolbar, type ButtonDef, type ToolbarID } from "../uitable.ts";
import { glyph, separator, showMenu, showMenuBelow, type MenuItem } from "./menu.ts";
import { confirmDrop } from "./opdialogs.ts";
import type { PaneView } from "./pane.ts";
import { expandHome, history, moveIndex } from "./rules.ts";
import { apply, type Shared } from "./shared.ts";
import { terminalButtons, terminalFolder, terminalHistory, terminalTarget, type TerminalTo } from "./termnav.ts";

/** PathsType carries dragged entries: a JSON array of Places. */
export const PathsType = "application/x-commander-paths";
/** SourceType tells where they were dragged from: "list" or "stash". */
export const SourceType = "application/x-commander-source";
/** TabType carries a dragged tab's ID. */
const TabType = "application/x-commander-tab";

/** tabIcon is the icon of a tab's kind: a terminal, a connection's folder, an archive's, the disk's. */
function tabIcon(tab: Tab): string {
	if (tab.kind === "terminal") return tab.terminal?.host ? "icon-ssh" : "icon-terminal";
	if (tab.place.archive) return "icon-pack";
	if (tab.place.connection) return "icon-sftp";
	return "icon-folder";
}

export class Chrome {
	constructor(private shared: Shared, private actions: Actions, private pane: PaneView) {
		this.wireTabs();
		this.wirePathRow();
		this.wireRows();
		this.wireList();
	}

	private get app() {
		return this.shared.app;
	}

	private get id(): PaneID {
		return this.pane.id;
	}

	/** render draws the chrome from the workspace. */
	render(): void {
		this.renderTabs();
		const shown = this.app.workspace.activeTab(this.id);
		if (shown?.kind === "terminal") {
			this.renderTerminalPath(shown);
			return;
		}
		const tab = this.pane.folderTab();
		if (!tab) return;
		this.renderPath(tab);
		this.renderToolbar(tab);
		this.renderRows();
	}

	// --- tabs --------------------------------------------------------------

	private renderTabs(): void {
		const strip = this.pane.el.tabs;
		const pane = this.app.workspace.pane(this.id);
		let active: HTMLElement | null = null;
		strip.replaceChildren(
			...(pane?.tabs ?? []).map((id) => {
				const tab = this.app.workspace.tab(id);
				const element = document.createElement("div");
				if (!tab) return element;
				const shown = id === pane!.active;
				element.className = "tab" + (shown ? " active" : "") + (tab.pinned ? " pinned" : "");
				element.dataset.tab = id;
				element.draggable = true;
				if (shown) active = element;
				if (tab.pinned) {
					const pin = document.createElement("span");
					pin.className = "pin-ind";
					pin.dataset.ui = "tab.pinned";
					pin.title = buttons["tab.pinned"].title;
					pin.textContent = buttons["tab.pinned"].emoji;
					element.appendChild(pin);
				}
				const kind = document.createElement("span");
				kind.className = "tab-icon";
				kind.appendChild(glyph(tabIcon(tab)));
				element.appendChild(kind);
				const text = document.createElement("span");
				text.className = "label";
				text.textContent = tabTitle(tab);
				element.title = tab.kind === "terminal" ? tabTitle(tab) : tab.display || tab.place.path;
				element.appendChild(text);
				if (!tab.pinned) {
					const close = document.createElement("span");
					close.className = "close";
					close.dataset.ui = "tab.close";
					close.title = buttons["tab.close"].title;
					close.appendChild(glyph(buttons["tab.close"].icon));
					close.addEventListener("click", (event) => {
						event.stopPropagation();
						this.actions.closeTab(id);
					});
					element.appendChild(close);
				}
				return element;
			}),
		);
		(active as HTMLElement | null)?.scrollIntoView({ inline: "nearest", block: "nearest" });
		this.updateOverflow();
	}

	/** updateOverflow shows the "All tabs" button only when the tabs do not all fit. */
	updateOverflow(): void {
		const strip = this.pane.el.tabs;
		this.pane.el.overflow.hidden = strip.scrollWidth - strip.clientWidth <= 1;
	}

	/** tabMenu is a tab's menu: at (x, y), else under the tab the pane shows (Ctrl+Shift+F10). */
	tabMenu(tab?: Tab, x?: number, y?: number): void {
		if (!tab) {
			tab = this.app.workspace.activeTab(this.id);
			const element = this.pane.el.tabs.querySelector<HTMLElement>(".tab.active");
			if (!tab || !element) return;
			element.scrollIntoView({ inline: "nearest", block: "nearest" });
			const rect = element.getBoundingClientRect();
			[x, y] = [rect.left, rect.bottom];
		}
		const pane = this.app.workspace.pane(this.id);
		const folder = tab.kind === "folder";
		const bookmarked = folder && (this.app.workspace.state?.bookmarks ?? []).some((b) => places.same(b.place, tab.place));
		const others = this.actions.otherTabs(this.id, tab.id);
		const there = other(this.id);
		const items = menuItems<"tab", MenuItem>("tab", {
			close: { disabled: !!tab.pinned, run: () => this.actions.closeTab(tab.id) },
			closeOthers: { disabled: others.length === 0, run: () => this.actions.closeOthers(this.id, tab.id) },
			pin: { label: tab.pinned ? "unpin" : "pin", run: () => void apply(this.app, "Pin", { setTab: { tab: tab.id, pinned: !tab.pinned } }) },
			rename: {
				run: async () => {
					const title = await inputFor("input.tabTitle", { title: tab.title ?? "" });
					await apply(this.app, "Rename tab", { setTab: { tab: tab.id, title: title ?? "" } });
				},
			},
			clone: folder ? {} : undefined,
			tabHere: { run: () => void this.actions.newTab(this.id, tab.place) },
			tabThere: { run: () => void this.actions.newTab(there, tab.place) },
			toOtherPane: {
				icon: "icon-arrow-" + (this.id === "left" ? "right" : "left"), disabled: (pane?.tabs.length ?? 0) <= 1,
				run: () => void apply(this.app, "Move tab", { moveTab: { tab: tab.id, pane: there, index: -1 } }, { activateTab: tab.id }),
			},
			bookmark: folder && !bookmarked ? { run: () => this.actions.bookmark(tab.place, tab.title || "") } : undefined,
		}, separator);
		showMenu(x ?? 0, y ?? 0, items);
	}

	private wireTabs(): void {
		const el = this.pane.el;
		const strip = el.tabs;
		strip.addEventListener("click", (event) => {
			const element = (event.target as Element).closest<HTMLElement>(".tab");
			const id = element?.dataset.tab;
			if (!id) return;
			this.shared.activate(this.id);
			if (this.app.workspace.pane(this.id)?.active !== id) void apply(this.app, "Tab", { activateTab: id });
		});
		strip.addEventListener("contextmenu", (event) => {
			const id = (event.target as Element).closest<HTMLElement>(".tab")?.dataset.tab;
			const tab = id ? this.app.workspace.tab(id) : undefined;
			if (!tab) return;
			event.preventDefault();
			this.tabMenu(tab, event.clientX, event.clientY);
		});
		// a vertical wheel scrolls the tabs sideways
		strip.addEventListener("wheel", (event) => {
			if (Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
			strip.scrollLeft += event.deltaY;
			event.preventDefault();
		}, { passive: false });
		new ResizeObserver(() => this.updateOverflow()).observe(strip);
		// tabs dragged within the strip, or to the other pane's
		strip.addEventListener("dragstart", (event) => {
			const id = (event.target as Element).closest<HTMLElement>(".tab")?.dataset.tab;
			if (!id || !event.dataTransfer) return;
			event.dataTransfer.setData(TabType, id);
			event.dataTransfer.effectAllowed = "move";
		});
		const row = strip.parentElement!;
		row.addEventListener("dragover", (event) => {
			if (!event.dataTransfer?.types.includes(TabType)) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "move";
		});
		row.addEventListener("drop", (event) => {
			const id = event.dataTransfer?.getData(TabType);
			if (!id) return;
			event.preventDefault();
			const tab = this.app.workspace.tab(id);
			const pane = this.app.workspace.pane(this.id);
			if (!tab || !pane) return;
			const elements = [...strip.querySelectorAll<HTMLElement>(".tab")];
			let drop = elements.findIndex((element) => {
				const rect = element.getBoundingClientRect();
				return event.clientX < rect.left + rect.width / 2;
			});
			if (drop < 0) drop = elements.length;
			const same = tab.pane === this.id;
			const index = moveIndex(same, same ? pane.tabs.indexOf(id) : -1, drop);
			if (same && pane.tabs.indexOf(id) === index) return;
			void apply(this.app, "Move tab", { moveTab: { tab: id, pane: this.id, index } }, { activateTab: id }, { activatePane: this.id });
		});
		el.overflow.addEventListener("click", (event) => {
			event.stopPropagation();
			this.allTabs();
		});
		el.newTab.addEventListener("click", (event) => {
			event.stopPropagation();
			this.shared.activate(this.id);
			void this.actions.newTab(this.id);
		});
		el.newTab.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.shared.activate(this.id);
			showMenuBelow(el.newTab, menuItems<"newTab", MenuItem>("newTab", {
				fileTab: { run: () => void this.actions.newTab(this.id) },
				terminalTab: { run: () => this.actions.terminalTab(this.id) },
			}, separator));
		});
		el.connections.addEventListener("click", (event) => {
			event.stopPropagation();
			this.shared.activate(this.id);
			this.app.hooks.showConnections?.(this.id, el.connections);
		});
		el.bookmarks.addEventListener("click", (event) => {
			event.stopPropagation();
			this.shared.activate(this.id);
			this.bookmarksMenu();
		});
	}

	/** allTabs lists the pane's tabs, the one picked shown ("All tabs", Ctrl+Shift+L). */
	allTabs(): void {
		const el = this.pane.el;
		const pane = this.app.workspace.pane(this.id);
		const items: MenuItem[] = (pane?.tabs ?? []).map((id) => {
			const tab = this.app.workspace.tab(id)!;
			return {
				id: "allTabs.entry",
				label: tab ? tabTitle(tab) : id,
				subtitle: tab?.kind === "folder" ? tab.display : undefined,
				icon: tab ? tabIcon(tab) : "icon-folder",
				run: () => {
					this.shared.activate(this.id);
					void apply(this.app, "Tab", { activateTab: id });
				},
			};
		});
		if (items.length === 0) items.push({ label: "(no tabs)", disabled: true });
		// under the button, or under the strip while every tab fits (the button hidden)
		showMenuBelow(el.overflow.hidden ? el.tabs : el.overflow, items);
	}

	/** bookmarksMenu is the bookmarks button's menu and Ctrl+B's: B bookmarks the folder, R removes its bookmark, then the bookmarks to open. */
	bookmarksMenu(): void {
		const folder = this.pane.folder();
		const bookmarks = this.app.workspace.state?.bookmarks ?? [];
		const here = !!folder && bookmarks.some((bookmark) => places.same(bookmark.place, folder));
		const does: Partial<Record<MenuAction, MenuItem>> = {
			bookmarkFolder: { disabled: !folder || here, run: () => folder && this.actions.bookmark(folder, this.pane.folderTab()?.title ?? "") },
			unbookmarkFolder: { disabled: !folder || !here, run: () => folder && void apply(this.app, "Bookmark", { removeBookmark: folder }) },
		};
		const items: MenuItem[] = [
			...letterMenus["Ctrl+B"]!.map((item) => ({ id: letterItemID("Ctrl+B", item), icon: item.icon, ...does[item.action!], key: item.key, label: item.label })),
			separator,
		];
		if (bookmarks.length === 0) items.push({ label: "(no bookmarks)", disabled: true });
		for (const bookmark of bookmarks) {
			const shown = bookmark.display || bookmark.place.path;
			items.push({
				id: "bookmarks.entry",
				label: bookmark.name && bookmark.name !== shown && bookmark.name !== bookmark.place.path ? `${bookmark.name} — ${shown}` : shown,
				icon: bookmark.place.connection ? "icon-globe" : bookmark.place.archive ? "icon-pack" : "icon-folder",
				run: () => void this.actions.newTab(this.id, bookmark.place),
				right: [{ ...rightAction("bookmarks.remove"), run: () => void apply(this.app, "Bookmark", { removeBookmark: bookmark.place }) }],
			});
		}
		showMenuBelow(this.pane.el.bookmarks, items);
	}

	// --- the path row ------------------------------------------------------

	private renderPath(tab: Tab): void {
		const el = this.pane.el;
		const display = this.pane.display() || "—";
		if (el.header.textContent !== display) {
			el.header.textContent = display;
			el.header.scrollLeft = el.header.scrollWidth;
		}
		const readOnly = this.pane.readOnly();
		el.pathRow.classList.toggle("read-only", readOnly);
		el.toolbar.classList.toggle("read-only", readOnly);
		const at = tab.historyIndex ?? 0;
		el.back.classList.toggle("nav-inactive", at <= 0);
		el.forward.classList.toggle("nav-inactive", at >= (tab.history?.length ?? 0) - 1);
		el.up.classList.toggle("nav-inactive", places.parent(tab.place) === null);
		el.refresh.classList.remove("nav-inactive");
	}

	/** renderTerminalPath draws a terminal tab's path row: its shell's folder, the buttons it has enabled. */
	private renderTerminalPath(tab: Tab): void {
		const el = this.pane.el;
		const display = terminalFolder(tab.terminal);
		if (el.header.textContent !== display) {
			el.header.textContent = display;
			el.header.scrollLeft = el.header.scrollWidth;
		}
		el.pathRow.classList.remove("read-only");
		const enabled = terminalButtons(tab.terminal);
		el.back.classList.toggle("nav-inactive", !enabled.back);
		el.forward.classList.toggle("nav-inactive", !enabled.forward);
		el.up.classList.toggle("nav-inactive", !enabled.up);
		el.refresh.classList.toggle("nav-inactive", !enabled.refresh);
	}

	/** shownTerminal is the terminal tab the pane shows, if it shows one. */
	private shownTerminal(): Tab | undefined {
		const tab = this.app.workspace.activeTab(this.id);
		return tab?.kind === "terminal" && tab.terminal ? tab : undefined;
	}

	/** terminalGo asks commanderd to take the terminal's shell somewhere (a cd typed at its prompt; Refresh types nothing). */
	private terminalGo(tab: Tab, to: TerminalTo, extra: { path?: string; index?: number } = {}): void {
		const terminal = tab.terminal?.id;
		if (!terminal) return;
		const words: Record<TerminalTo, string> = { back: "Back", forward: "Forward", history: "Back", up: "Up", folder: "CD", refresh: "Refresh" };
		this.app.api.terminals.Navigate({ terminal, to, ...extra }).catch((error) => failed(words[to], error));
	}

	/** go runs a path row button: in a folder tab the tab's own navigation, in a terminal tab its shell's. */
	private go(to: "back" | "forward" | "up" | "refresh"): void {
		const terminal = this.shownTerminal();
		if (terminal) {
			this.shared.activate(this.id);
			this.terminalGo(terminal, to);
			return;
		}
		if (to === "refresh") this.pane.refresh();
		else this.actions[to](this.id);
	}

	/** historyMenu lists where Back or Forward go (under the Back button: Ctrl+H). */
	historyMenu(anchor: HTMLElement = this.pane.el.back, direction: "back" | "forward" = "back"): void {
		const terminal = this.shownTerminal();
		if (terminal) {
			const ready = !!terminal.terminal?.ready && !terminal.terminal?.exited;
			const items: MenuItem[] = terminalHistory(terminal.terminal, direction).map((step) => ({
				id: "history.entry",
				label: step.folder || "/",
				icon: "icon-folder",
				disabled: !ready,
				run: () => this.terminalGo(terminal, "history", { index: step.index }),
			}));
			if (items.length === 0) items.push({ label: "(no entries)", disabled: true });
			showMenuBelow(anchor, items);
			return;
		}
		const tab = this.pane.folderTab();
		if (!tab) return;
		const items: MenuItem[] = history(tab, direction).map((step) => ({
			id: "history.entry",
			label: step.place.archive ? places.archivePath(step.place) : step.place.path || "/",
			icon: step.place.archive ? "icon-pack" : "icon-folder",
			run: () => this.actions.navigate(this.id, step.place),
		}));
		if (items.length === 0) items.push({ label: "(no entries)", disabled: true });
		showMenuBelow(anchor, items);
	}

	private wirePathRow(): void {
		const el = this.pane.el;
		const gate = (button: HTMLElement, run: () => void) =>
			button.addEventListener("click", () => {
				if (!button.classList.contains("nav-inactive")) run();
			});
		gate(el.back, () => this.go("back"));
		gate(el.forward, () => this.go("forward"));
		gate(el.up, () => this.go("up"));
		gate(el.refresh, () => this.go("refresh"));
		for (const [button, direction] of [[el.back, "back"], [el.forward, "forward"]] as const) {
			// a right-click, or holding the button, lists the history
			button.addEventListener("contextmenu", (event) => {
				event.preventDefault();
				this.historyMenu(button, direction);
			});
			let timer = 0;
			let held = false;
			button.addEventListener("pointerdown", (event) => {
				if (event.button !== 0) return;
				held = false;
				timer = window.setTimeout(() => {
					held = true;
					this.historyMenu(button, direction);
				}, 400);
			});
			for (const name of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(name, () => clearTimeout(timer));
			button.addEventListener("click", (event) => {
				if (held) {
					event.stopImmediatePropagation();
					held = false;
				}
			}, true);
		}
		el.header.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			this.shared.activate(this.id);
			const terminal = this.shownTerminal();
			if (terminal) {
				const folder = terminal.terminal?.folder ?? "";
				const ready = !!terminal.terminal?.ready && !terminal.terminal?.exited;
				showMenu(event.clientX, event.clientY, menuItems<"path", MenuItem>("path", {
					copy: { disabled: !folder, run: () => void this.actions.copyText(folder) },
					cdInto: { disabled: !ready, run: () => void this.cdInto() },
				}, separator));
				return;
			}
			const folder = this.pane.folder();
			showMenu(event.clientX, event.clientY, menuItems<"path", MenuItem>("path", {
				copy: { disabled: !folder, run: () => void this.actions.copyText(this.actions.pathText(this.id, null)) },
				cdInto: { run: () => void this.cdInto() },
			}, separator));
		});
	}

	/** cdInto shows a folder typed in a dialog ("~" the home folder). */
	async cdInto(): Promise<void> {
		const terminal = this.shownTerminal();
		if (terminal) {
			// a terminal's: its shell taken there by a cd typed at its prompt
			const folder = terminal.terminal?.folder ?? "";
			const typed = await inputFor("input.cdInto", { path: folder });
			const target = typed ? terminalTarget(folder, typed) : null;
			if (target) this.terminalGo(terminal, "folder", { path: target });
			return;
		}
		const current = this.pane.folder();
		const typed = await inputFor("input.cdInto", { path: current && places.onDisk(current) ? current.path : "" });
		if (!typed) return;
		try {
			const home = await this.app.api.files.Home();
			const place: Place = { path: expandHome(typed, home.path) };
			// a path typed elsewhere than the disk stays on the folder's connection
			if (current?.connection && !typed.startsWith("/")) place.connection = current.connection;
			this.actions.navigate(this.id, place);
		} catch (error) {
			await failed("CD", error);
		}
	}

	// --- the toolbar -------------------------------------------------------

	private renderToolbar(tab: Tab): void {
		const view = this.app.views.get(tab.id);
		const readOnly = this.pane.readOnly();
		const pasteable = (this.app.workspace.state?.clipboard?.places?.length ?? 0) > 0;
		const make = (id: ToolbarID, run: () => void, disabled = false, icon?: string): HTMLButtonElement => {
			const def: ButtonDef = buttons[id];
			const write = def.dimmed?.includes("readOnly") ?? false;
			const element = document.createElement("button");
			element.type = "button";
			element.className = "tool";
			element.dataset.ui = id;
			element.title = def.titleWhen?.deleteForGood && this.actions.deleteForGood(this.id) ? def.titleWhen.deleteForGood : def.title;
			element.appendChild(glyph(icon ?? def.icon!, ""));
			element.disabled = disabled || (write && readOnly);
			element.addEventListener("click", (event) => {
				event.stopPropagation();
				this.shared.activate(this.id);
				run();
			});
			if (write && readOnly) element.title += " (read-only filesystem)";
			return element;
		};
		const lit = (element: HTMLElement, on: boolean) => {
			element.classList.toggle("active", on);
			return element;
		};
		const signature = [tab.id, readOnly, pasteable, !!tab.showHidden, view.filterShown, view.searchShown, this.shared.os(), this.actions.deleteForGood(this.id)].join("|");
		if (this.pane.el.toolbar.dataset.signature === signature) return;
		this.pane.el.toolbar.dataset.signature = signature;
		const does: Record<ToolbarID, (() => HTMLElement) | undefined> = {
			"toolbar.disks": this.shared.os() === "windows" ? () => make("toolbar.disks", () => void this.disksMenu()) : undefined,
			"toolbar.home": () => make("toolbar.home", () => void this.actions.home(this.id)),
			"toolbar.properties": () => make("toolbar.properties", () => void this.actions.properties(this.id)),
			"toolbar.mkdir": () => make("toolbar.mkdir", () => void this.actions.make(this.id, "folder")),
			"toolbar.newFile": () => make("toolbar.newFile", () => void this.actions.make(this.id, "file")),
			"toolbar.delete": () => make("toolbar.delete", () => void this.actions.remove(this.id, this.pane.targets())),
			"toolbar.clone": () => make("toolbar.clone", () => void this.actions.clone(this.id)),
			"toolbar.symlink": () => make("toolbar.symlink", () => void this.actions.symlink(this.id)),
			"toolbar.cut": () => make("toolbar.cut", () => this.actions.clipboard(this.id, true)),
			"toolbar.copy": () => make("toolbar.copy", () => this.actions.clipboard(this.id, false)),
			"toolbar.paste": () => make("toolbar.paste", () => void this.actions.paste(this.id), !pasteable),
			"toolbar.filter": () => lit(make("toolbar.filter", () => this.toggleFilter()), view.filterShown),
			"toolbar.hidden": () => lit(make("toolbar.hidden", () => void apply(this.app, "Hidden files", { setTab: { tab: tab.id, showHidden: !tab.showHidden } }),
				false, tab.showHidden ? buttons["toolbar.hidden"].iconWhen.hiddenShown : undefined), !!tab.showHidden),
			"toolbar.search": () => lit(make("toolbar.search", () => this.toggleSearch()), view.searchShown),
			"toolbar.terminal": () => make("toolbar.terminal", () => this.actions.openInTerminal(this.id)),
		};
		const elements: HTMLElement[] = [];
		for (const id of toolbar) {
			if (id === "|") elements.push(Object.assign(document.createElement("span"), { className: "sep" }));
			else if (id === " ") elements.push(Object.assign(document.createElement("span"), { className: "spacer" }));
			else {
				const made = does[id]?.();
				if (made) elements.push(made);
			}
		}
		this.pane.el.toolbar.replaceChildren(...elements);
	}

	private async disksMenu(): Promise<void> {
		try {
			const volumes = (await this.app.api.connections.Volumes()) ?? [];
			showMenuBelow(this.pane.el.toolbar.firstElementChild ?? this.pane.el.toolbar, volumes.map((volume) => ({
				id: "disks.entry",
				label: volume.label ? `${volume.place.path} ${volume.label}` : volume.place.path,
				icon: "icon-disks",
				run: () => this.actions.navigate(this.id, volume.place),
			})));
		} catch (error) {
			await failed("Disks", error);
		}
	}

	// --- the filter and search rows ----------------------------------------

	/** toggleFilter opens the filter row (empty) or closes it; it and the search row are never open together. */
	toggleFilter(): void {
		const view = this.pane.view();
		if (!view) return;
		view.filterShown = !view.filterShown;
		view.filter = "";
		if (view.filterShown && view.searchShown) {
			view.searchShown = false;
			this.pane.stopSearch();
		}
		this.render();
		this.pane.scheduleArrange();
		if (view.filterShown) this.pane.el.filter.focus();
	}

	toggleSearch(): void {
		const view = this.pane.view();
		if (!view) return;
		view.searchShown = !view.searchShown;
		if (view.searchShown && view.filterShown) {
			view.filterShown = false;
			view.filter = "";
		}
		if (!view.searchShown) this.pane.stopSearch();
		this.render();
		this.pane.scheduleArrange();
		if (view.searchShown) this.pane.el.search.focus();
	}

	private renderRows(): void {
		const el = this.pane.el;
		const view = this.pane.view();
		el.filterRow.hidden = !view?.filterShown;
		el.searchRow.hidden = !view?.searchShown;
		if (!view) return;
		if (el.filter.value !== view.filter) el.filter.value = view.filter;
		if (document.activeElement !== el.search && el.search.value !== view.search) el.search.value = view.search;
		el.searchCase.classList.toggle("active", view.searchCaseSensitive);
	}

	private wireRows(): void {
		const el = this.pane.el;
		el.filter.addEventListener("input", () => {
			const view = this.pane.view();
			if (!view) return;
			view.filter = el.filter.value;
			this.pane.scheduleArrange();
		});
		el.filter.addEventListener("keydown", (event) => {
			if (event.key === "Escape" || event.key === "Enter" || event.key === "ArrowDown") {
				event.preventDefault();
				el.filter.blur();
			}
		});
		el.filterClear.addEventListener("click", () => {
			const view = this.pane.view();
			if (!view) return;
			view.filter = "";
			el.filter.value = "";
			this.pane.scheduleArrange();
			el.filter.focus();
		});
		const run = () => {
			const view = this.pane.view();
			if (!view) return;
			view.search = el.search.value;
			el.search.blur();
			this.pane.startSearch();
		};
		el.search.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				run();
			} else if (event.key === "Escape") {
				event.preventDefault();
				el.search.blur();
			}
		});
		el.searchGo.addEventListener("click", run);
		el.searchCase.addEventListener("click", () => {
			const view = this.pane.view();
			if (!view) return;
			view.searchCaseSensitive = !view.searchCaseSensitive;
			el.searchCase.classList.toggle("active", view.searchCaseSensitive);
			if (this.pane.searching()) this.pane.startSearch();
		});
	}

	// --- the list ----------------------------------------------------------

	private rowIndex(event: Event): number {
		const row = (event.target as Element).closest<HTMLElement>(".row");
		return row?.dataset.index !== undefined ? Number(row.dataset.index) : -1;
	}

	private wireList(): void {
		const el = this.pane.el;
		const list = el.list;
		// any press in the pane makes it the active one
		// a click into a quick viewer gives it the focus and leaves the active pane as it is
		el.section.addEventListener("pointerdown", (event) => {
			if (!(event.target as Element | null)?.closest?.(".quick-viewer")) this.shared.activate(this.id);
		}, true);
		// A double click is the second click's count (event.detail), not a
		// dblclick event: the first click may draw the rows again (the pane
		// becoming the active one), and a browser sends dblclick only when
		// both clicks land on one element.
		list.addEventListener("click", (event) => {
			const index = this.rowIndex(event);
			if (index < 0) return;
			if (event.detail === 2 && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
				const item = this.pane.rows[index];
				this.pane.setCursor(item.key);
				void this.actions.open(this.id, item);
				return;
			}
			this.pane.click(index, event);
		});
		list.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			const index = this.rowIndex(event);
			const item = index >= 0 ? this.pane.rows[index] : undefined;
			if (!item || item.parent) {
				if (!item) this.actions.folderMenu(this.id, event.clientX, event.clientY);
				return;
			}
			this.pane.setCursor(item.key);
			this.actions.rowMenu(this.id, item, event.clientX, event.clientY);
		});
		list.addEventListener("dragstart", (event) => {
			const index = this.rowIndex(event);
			const item = this.pane.rows[index];
			if (!item || item.parent || !event.dataTransfer) return;
			const view = this.pane.view();
			const items = view?.selection.has(item.key) ? this.pane.targets() : [item];
			const dragged = items.map((one) => this.pane.placeOf(one));
			event.dataTransfer.setData(PathsType, JSON.stringify(dragged));
			event.dataTransfer.setData(SourceType, "list");
			event.dataTransfer.setData("text/plain", items.map((one) => this.actions.pathText(this.id, one)).join("\n"));
			event.dataTransfer.effectAllowed = "copyMove";
		});
		list.addEventListener("dragover", (event) => {
			if (!event.dataTransfer?.types.includes(PathsType) || !this.pane.folder() || this.pane.readOnly()) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "copy";
			list.classList.add("drop-hover");
		});
		list.addEventListener("dragleave", (event) => {
			if (list.contains(event.relatedTarget as Node | null)) return;
			list.classList.remove("drop-hover");
		});
		list.addEventListener("drop", (event) => {
			list.classList.remove("drop-hover");
			const raw = event.dataTransfer?.getData(PathsType);
			if (!raw) return;
			event.preventDefault();
			void this.dropped(raw);
		});
	}

	/** dropped asks how entries dropped on the list go into its folder, and starts the job. */
	private async dropped(raw: string): Promise<void> {
		const target = this.pane.folder();
		if (!target) return;
		let sources: Place[];
		try {
			sources = JSON.parse(raw) as Place[];
		} catch {
			return;
		}
		if (!Array.isArray(sources) || sources.length === 0) return;
		// entries already in the folder stay
		if (sources.every((source) => places.same(places.parent(source), target))) return;
		this.shared.activate(this.id);
		const what = sources.length === 1 ? `"${places.base(sources[0])}"` : `${sources.length} items`;
		const answer = await confirmDrop(say("drop.entries", { what, folder: this.pane.display() }).text);
		if (!answer) return;
		const kind = answer.endsWith("move") ? "move" : "copy";
		await this.actions.start({ kind, sources, target, queue: answer.startsWith("queue") });
	}
}
