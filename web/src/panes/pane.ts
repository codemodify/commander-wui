// One pane: what its active tab shows. A folder tab's folder is listed
// (Files.Listing, one stream per pane, ended when the tab or its folder
// changes or the pane shows a terminal), sorted, filtered and without
// hidden entries as the tab and its View ask, and drawn virtualized: only
// the rows in sight are in the DOM. The cursor, the selection and the
// scroll are the View's, never the daemon's.

import type { PaneID, View } from "../app.ts";
import type { Place, Tab } from "../commanderapi.ts";
import { RemoteError } from "app-client-typescript";
import * as places from "../places.ts";
import { arrange, itemOf, Listing, type Item } from "./entries.ts";
import { formatTime, humanSize } from "./format.ts";
import { glyph } from "./menu.ts";
import { clamp, follow, inOrder, prune, range, selectAll, toggle, TypeSearch, match } from "./selection.ts";
import { gridTemplate, type Shared } from "./shared.ts";
import { fileList, rowIcon } from "../uitable.ts";

/** SearchLimit stops a search after that many found, as the old UI did (it asked for a thousand). */
const SearchLimit = 5000;

/** Buffer is how many rows are drawn above and below those in sight. */
const Buffer = 10;

interface Search {
	tab: string;
	key: string;
	items: Item[];
	abort: AbortController;
	running: boolean;
	version: number;
}

/** PaneElements are a pane's elements in index.html. */
export class PaneElements {
	section: HTMLElement;
	tabs: HTMLElement;
	overflow: HTMLElement;
	newTab: HTMLElement;
	connections: HTMLElement;
	bookmarks: HTMLElement;
	pathRow: HTMLElement;
	header: HTMLElement;
	back: HTMLElement;
	forward: HTMLElement;
	up: HTMLElement;
	refresh: HTMLElement;
	toolbar: HTMLElement;
	filterRow: HTMLElement;
	filter: HTMLInputElement;
	filterClear: HTMLElement;
	searchRow: HTMLElement;
	search: HTMLInputElement;
	searchGo: HTMLElement;
	searchCase: HTMLElement;
	columns: HTMLElement;
	list: HTMLElement;
	terminal: HTMLElement;
	overlay: HTMLElement;
	overlayText: HTMLElement;
	overlayCancel: HTMLElement;

	constructor(id: PaneID) {
		const get = <T extends HTMLElement = HTMLElement>(name: string): T => {
			const found = document.getElementById(`${name}-${id}`);
			if (!found) throw new Error(`index.html has no #${name}-${id}`);
			return found as T;
		};
		this.section = document.querySelector<HTMLElement>(`.pane[data-pane="${id}"]`)!;
		this.tabs = get("tabs");
		this.overflow = get("tabs-overflow");
		this.newTab = get("new-tab");
		this.connections = get("connections");
		this.bookmarks = get("bookmarks");
		this.pathRow = get("path-row");
		this.header = get("hdr");
		this.back = get("nav-back");
		this.forward = get("nav-forward");
		this.up = get("nav-up");
		this.refresh = get("nav-refresh");
		this.toolbar = get("toolbar");
		this.filterRow = get("filter-row");
		this.filter = get<HTMLInputElement>("filter");
		this.filterClear = get("filter-clear");
		this.searchRow = get("search-row");
		this.search = get<HTMLInputElement>("search");
		this.searchGo = get("search-go");
		this.searchCase = get("search-case");
		this.columns = get("cols");
		this.list = get("list");
		this.terminal = get("term");
		this.overlay = get("overlay");
		this.overlayText = get("overlay-text");
		this.overlayCancel = get("overlay-cancel");
	}
}

export class PaneView {
	readonly el: PaneElements;
	/** rows are what the list shows, in order; index finds a row by key. */
	rows: Item[] = [];
	index = new Map<string, number>();
	readonly typed = new TypeSearch();

	private listing: Listing | null = null;
	private listingTab = "";
	private listingKey = "";
	private listingAbort: AbortController | null = null;
	/** cache keeps each tab's last listing, shown at once when the tab comes back while it is listed again. */
	private cache = new Map<string, { key: string; listing: Listing }>();
	private search: Search | null = null;
	/** sizes are folders' sizes computed in the folder listed (null: being computed), by key. */
	private sizes = new Map<string, number | null>();
	private sizesKey = "";
	private sizesVersion = 0;
	/** seen is the place each tab's View is about, so that a View starts over in a new folder. */
	private seen = new Map<string, Place>();
	private arranged = "";
	private arrangedData = "";
	private arrangeQueued = false;
	private paintQueued = false;
	private rowHeight = 22;
	private shownTerminal: string | null = null;
	private restoreScroll = false;
	private revealCursor = false;
	private overlayOwner: AbortController | null = null;
	/** expected is where the cursor goes when a tab arrives at a place (a search's file shown in its folder). */
	private expected: { tab: string; key: string; cursor: string } | null = null;
	private message = document.createElement("div");

	constructor(readonly id: PaneID, private shared: Shared) {
		this.el = new PaneElements(id);
		this.message.style.cssText = "padding:8px 10px;color:var(--fg-dim);font-size:calc(12px * var(--text-scale));white-space:pre-wrap";
		this.el.list.addEventListener("scroll", () => {
			const view = this.view();
			if (view && !this.restoreScroll) view.scrollTop = this.el.list.scrollTop;
			this.schedulePaint();
		}, { passive: true });
		new ResizeObserver(() => this.schedulePaint()).observe(this.el.list);
		this.el.overlayCancel.addEventListener("click", () => this.cancelOverlay());
	}

	get app() {
		return this.shared.app;
	}

	/** tab is the tab the pane shows. */
	tab(): Tab | undefined {
		return this.app.workspace.activeTab(this.id);
	}

	/** folderTab is the tab the pane shows when it is a folder tab. */
	folderTab(): Tab | undefined {
		const tab = this.tab();
		return tab?.kind === "folder" ? tab : undefined;
	}

	view(): View | null {
		const tab = this.folderTab();
		return tab ? this.app.views.get(tab.id) : null;
	}

	/** folder is the folder the pane shows; null for a terminal. */
	folder(): Place | null {
		return this.folderTab()?.place ?? null;
	}

	/** readOnly tells whether the folder's file system takes no changes. */
	readOnly(): boolean {
		const tab = this.folderTab();
		return !!tab?.readOnly || (!!this.listing && this.listing.readOnly && this.listingTab === tab?.id);
	}

	/** display is the folder as a person reads it. */
	display(): string {
		const tab = this.folderTab();
		if (!tab) return "";
		return tab.display || (this.listingTab === tab.id ? this.listing?.display : "") || tab.place.path;
	}

	/** searching tells whether the rows are a search's results. */
	searching(): boolean {
		const tab = this.folderTab();
		const view = this.view();
		return !!(tab && view?.searchShown && this.search && this.search.tab === tab.id && this.search.key === places.key(tab.place));
	}

	/** placeOf is where a row's entry is. */
	placeOf(item: Item): Place {
		const folder = this.folder()!;
		if (item.parent) return places.parent(folder) ?? folder;
		return places.child(folder, item.key);
	}

	cursorIndex(): number {
		const view = this.view();
		const found = view?.cursor != null ? this.index.get(view.cursor) : undefined;
		return found ?? 0;
	}

	cursorItem(): Item | undefined {
		return this.rows[this.cursorIndex()];
	}

	/** targets are what an action acts on: the selection, in the rows' order, else the entry at the cursor. */
	targets(): Item[] {
		const view = this.view();
		if (!view) return [];
		if (view.selection.size > 0) return inOrder(this.rows, view.selection).map((key) => this.rows[this.index.get(key)!]);
		const item = this.cursorItem();
		return item && !item.parent ? [item] : [];
	}

	// --- following the workspace -------------------------------------------

	/** sync shows what the workspace says the pane shows; the chrome (tabs, path row, toolbar) is drawn by the caller. */
	sync(): void {
		const tab = this.tab();
		this.el.section.classList.toggle("active", this.shared.activePane() === this.id);
		const terminal = tab?.kind === "terminal";
		this.showTerminal(terminal ? tab! : null);
		if (!tab || terminal) {
			this.stopListing();
			return;
		}
		const key = places.key(tab.place);
		const before = this.seen.get(tab.id);
		if (before && !places.same(before, tab.place)) this.startOver(tab, before);
		this.seen.set(tab.id, tab.place);
		for (const id of this.seen.keys()) if (!this.app.workspace.tab(id)) this.forget(id);
		if (this.search && (this.search.tab !== tab.id || this.search.key !== key)) this.stopSearch();
		if (this.sizesKey !== key) {
			this.sizes.clear();
			this.sizesKey = key;
			this.sizesVersion++;
		}
		if (this.listingTab !== tab.id || this.listingKey !== key || !this.listingAbort) this.startListing(tab);
		this.scheduleArrange();
	}

	/** forget drops what the pane kept of a tab that is gone. */
	private forget(tab: string): void {
		this.seen.delete(tab);
		this.cache.delete(tab);
	}

	/** expect puts the cursor on name once the tab shows place. */
	expect(tab: string, place: Place, name: string): void {
		this.expected = { tab, key: places.key(place), cursor: name };
	}

	/** startOver gives a tab's View a fresh start in the folder it went to: the cursor on the folder it came from when it went up. */
	private startOver(tab: Tab, before: Place): void {
		const view = this.app.views.get(tab.id);
		view.selection.clear();
		view.anchor = null;
		view.scrollTop = 0;
		const up = places.parent(before);
		view.cursor = up && places.same(up, tab.place) ? places.base(before) : null;
		if (this.expected && this.expected.tab === tab.id && this.expected.key === places.key(tab.place)) view.cursor = this.expected.cursor;
		this.expected = null;
		this.revealCursor = view.cursor !== null;
	}

	private showTerminal(tab: Tab | null): void {
		const el = this.el;
		const terminal = tab !== null;
		el.terminal.classList.toggle("active", terminal);
		// a terminal keeps the path row: its shell's folder, Back, Forward, Up, Refresh (termnav.ts)
		for (const element of [el.list, el.columns, el.toolbar]) element.hidden = terminal;
		el.pathRow.hidden = false;
		if (terminal) {
			el.filterRow.hidden = true;
			el.searchRow.hidden = true;
		}
		if (tab && this.shownTerminal !== tab.id) {
			this.shownTerminal = tab.id;
			this.app.hooks.showTerminal?.(this.id, tab.id, el.terminal);
		} else if (!tab && this.shownTerminal) {
			this.shownTerminal = null;
			this.app.hooks.hideTerminal?.(this.id);
		}
	}

	// --- the listing -------------------------------------------------------

	private stopListing(): void {
		this.listingAbort?.abort();
		this.listingAbort = null;
		this.listingTab = "";
		this.listingKey = "";
	}

	/** startListing lists a tab's folder, showing what was last listed of it until the daemon's first batch. */
	private startListing(tab: Tab): void {
		const key = places.key(tab.place);
		const same = this.listingTab === tab.id && this.listingKey === key && this.listing;
		this.listingAbort?.abort();
		const abort = new AbortController();
		this.listingAbort = abort;
		if (!same) {
			const cached = this.cache.get(tab.id);
			this.listing = cached && cached.key === key ? cached.listing : new Listing();
			this.cache.set(tab.id, { key, listing: this.listing });
			this.restoreScroll = true;
		}
		this.listingTab = tab.id;
		this.listingKey = key;
		const listing = this.listing!;
		listing.complete = false;
		const place = tab.place;
		void (async () => {
			try {
				const updates = await this.app.api.files.Listing(place, { signal: abort.signal });
				for await (const update of updates) {
					if (abort.signal.aborted) return;
					listing.apply(update);
					this.scheduleArrange();
				}
				if (abort.signal.aborted) return;
				throw new Error("the listing ended");
			} catch (error) {
				if (abort.signal.aborted) return;
				if (error instanceof RemoteError) {
					listing.error = `${places.base(place)}: ${error.message}`;
					listing.complete = true;
					listing.version++;
					this.scheduleArrange();
					return;
				}
				// the connection went: list again once it is back
				setTimeout(() => {
					if (this.listingAbort === abort) {
						this.listingAbort = null;
						const now = this.folderTab();
						if (now) this.startListing(now);
					}
				}, 1000);
			}
		})();
	}

	/** refresh lists the folder again. */
	refresh(): void {
		const tab = this.folderTab();
		if (!tab) return;
		this.listingAbort?.abort();
		this.listingAbort = null;
		this.sizes.clear();
		this.sizesVersion++;
		this.startListing(tab);
	}

	// --- search ------------------------------------------------------------

	/** startSearch searches the folder (Files.Search) for the View's pattern; its results take the rows' place. */
	startSearch(): void {
		const tab = this.folderTab();
		const view = this.view();
		if (!tab || !view) return;
		const pattern = view.search.trim();
		this.stopSearch();
		if (!pattern) {
			this.scheduleArrange();
			return;
		}
		const abort = new AbortController();
		const search: Search = { tab: tab.id, key: places.key(tab.place), items: [], abort, running: true, version: 0 };
		this.search = search;
		view.cursor = null;
		view.selection.clear();
		view.scrollTop = 0;
		this.el.list.scrollTop = 0;
		this.showOverlay(`Searching for "${pattern}"…`, abort);
		void (async () => {
			try {
				const found = await this.app.api.files.Search(
					{ place: tab.place, pattern, caseSensitive: view.searchCaseSensitive, limit: SearchLimit },
					{ signal: abort.signal },
				);
				for await (const one of found) {
					if (abort.signal.aborted) break;
					search.items.push(itemOf(one.entry, one.path, true));
					search.version++;
					this.scheduleArrange();
				}
			} catch (error) {
				if (!abort.signal.aborted) console.warn("search:", error);
			} finally {
				search.running = false;
				this.hideOverlay(abort);
				this.scheduleArrange();
			}
		})();
		this.scheduleArrange();
	}

	stopSearch(): void {
		if (!this.search) return;
		this.search.abort.abort();
		this.search = null;
		this.scheduleArrange();
	}

	// --- folder sizes ------------------------------------------------------

	/** sizeOf is a folder's size computed so far: a number, null while computed, undefined when not asked. */
	sizeOf(item: Item): number | null | undefined {
		return this.sizes.get(item.key);
	}

	/** computeSize counts what a folder holds (Files.Size), shown in the size column. */
	async computeSize(item: Item, signal?: AbortSignal): Promise<void> {
		if (!item.folder || item.parent) return;
		const key = this.sizesKey;
		const place = this.placeOf(item);
		this.sizes.set(item.key, null);
		this.sizesVersion++;
		this.scheduleArrange();
		try {
			const size = await this.app.api.files.Size(place, { signal });
			if (this.sizesKey === key) this.sizes.set(item.key, size.bytes);
		} catch (error) {
			if (this.sizesKey === key) this.sizes.delete(item.key);
			if (!signal?.aborted) console.debug("size:", error);
		}
		this.sizesVersion++;
		this.scheduleArrange();
	}

	/** computeAll counts every folder's size, one after the other, under the overlay (Esc cancels). */
	async computeAll(): Promise<void> {
		const folders = this.rows.filter((row) => row.folder && !row.parent);
		if (folders.length === 0) return;
		const abort = new AbortController();
		this.showOverlay(`Computing 0 / ${folders.length}…`, abort);
		let done = 0;
		for (const item of folders) {
			if (abort.signal.aborted) break;
			await this.computeSize(item, abort.signal);
			done++;
			this.el.overlayText.textContent = `Computing ${done} / ${folders.length}…`;
		}
		this.hideOverlay(abort);
	}

	// --- the overlay -------------------------------------------------------

	private showOverlay(text: string, owner: AbortController): void {
		this.overlayOwner = owner;
		this.el.overlayText.textContent = text;
		this.el.overlay.hidden = false;
	}

	private hideOverlay(owner: AbortController): void {
		if (this.overlayOwner !== owner) return;
		this.overlayOwner = null;
		this.el.overlay.hidden = true;
	}

	/** cancelOverlay cancels what the overlay waits on (a search, sizes); it tells whether there was something. */
	cancelOverlay(): boolean {
		const owner = this.overlayOwner;
		if (!owner) return false;
		owner.abort();
		this.hideOverlay(owner);
		return true;
	}

	// --- the rows ----------------------------------------------------------

	scheduleArrange(): void {
		if (this.arrangeQueued) return;
		this.arrangeQueued = true;
		requestAnimationFrame(() => {
			this.arrangeQueued = false;
			this.arrange();
		});
	}

	/** arrange makes the rows again when what they come from changed, keeping the cursor, selection and scroll where they were. */
	arrange(force = false): void {
		const tab = this.folderTab();
		const view = this.view();
		if (!tab || !view) {
			this.rows = [];
			this.index = new Map();
			this.arranged = "";
			return;
		}
		const searching = this.searching();
		const listing = this.listingTab === tab.id ? this.listing : null;
		const data = [tab.id, places.key(tab.place), searching ? `s${this.search!.version}` : `l${listing?.version ?? -1}`].join("\u0000");
		const signature = [data, tab.sort.column, !!tab.sort.descending, !!tab.showHidden, view.filterShown ? view.filter : "", this.sizesVersion].join("\u0000");
		if (signature === this.arranged && !force) {
			this.paint();
			return;
		}
		this.arranged = signature;
		const list = this.el.list;
		const before = this.rows;
		const settled = searching || !!listing?.complete;
		// the row at the top of the list stays at the top as entries come and go
		let anchor: { key: string; offset: number } | null = null;
		if (!this.restoreScroll && settled && before.length > 0 && list.scrollTop > 0) {
			const top = Math.min(before.length - 1, Math.floor(list.scrollTop / this.rowHeight));
			anchor = { key: before[top].key, offset: list.scrollTop - top * this.rowHeight };
		}
		const items = searching ? this.search!.items : (listing?.items.values() ?? []);
		this.rows = arrange(items, {
			sort: tab.sort,
			showHidden: !!tab.showHidden,
			filter: view.filterShown ? view.filter : "",
			sizes: this.sizes,
			parent: !searching && places.parent(tab.place) !== null,
		});
		this.index = new Map(this.rows.map((row, i) => [row.key, i]));
		// entries that went take the cursor and the selection along; a filter or a sort leaves them be
		const entriesChanged = data !== this.arrangedData;
		this.arrangedData = data;
		if (settled && entriesChanged) {
			// what is still there, filtered out or not
			const there = searching ? new Set(this.search!.items.map((item) => item.key)) : (listing?.items ?? new Map());
			const present = { has: (key: string) => there.has(key) || this.index.has(key) };
			if (view.cursor !== null && !present.has(view.cursor) && !this.revealCursor) {
				view.cursor = follow(view.cursor, before.map((row) => row.key), this.index);
			}
			prune(view.selection, present);
			if (view.anchor !== null && !present.has(view.anchor)) view.anchor = null;
		}
		const height = this.rows.length * this.rowHeight;
		if (this.restoreScroll) {
			if (settled || height >= view.scrollTop + list.clientHeight) {
				list.scrollTop = view.scrollTop;
				this.restoreScroll = false;
			}
		} else if (anchor) {
			const at = this.index.get(anchor.key);
			if (at !== undefined) list.scrollTop = at * this.rowHeight + anchor.offset;
		}
		if (this.revealCursor && view.cursor !== null) {
			const at = this.index.get(view.cursor);
			if (at !== undefined) {
				this.reveal(at);
				this.revealCursor = false;
			} else if (settled) this.revealCursor = false;
		}
		this.paint();
	}

	schedulePaint(): void {
		if (this.paintQueued) return;
		this.paintQueued = true;
		requestAnimationFrame(() => {
			this.paintQueued = false;
			this.paint();
		});
	}

	/** paint draws the rows in sight, between two spacers that stand for the others. */
	paint(): void {
		const list = this.el.list;
		const tab = this.folderTab();
		const view = this.view();
		if (!tab || !view) {
			list.replaceChildren();
			return;
		}
		const columns = this.shared.columns;
		const template = gridTemplate(columns);
		const total = this.rows.length;
		const rowHeight = this.rowHeight;
		const viewport = list.clientHeight || 600;
		const maxScroll = Math.max(0, total * rowHeight - viewport);
		if (list.scrollTop > maxScroll && !this.restoreScroll) list.scrollTop = maxScroll;
		const top = list.scrollTop;
		let first = Math.max(0, Math.floor(top / rowHeight) - Buffer);
		const last = Math.min(total, Math.ceil((top + viewport) / rowHeight) + Buffer);
		if (first > last) first = last;
		const cursor = this.cursorIndex();
		const searching = this.searching();
		const children: HTMLElement[] = [spacer(first * rowHeight)];
		for (let i = first; i < last; i++) children.push(this.buildRow(this.rows[i], i, i === cursor, view.selection, template, searching));
		children.push(spacer((total - last) * rowHeight));
		const listing = this.listingTab === tab.id ? this.listing : null;
		if (!searching && listing?.error) {
			this.message.textContent = listing.error;
			children.push(this.message);
		} else if (searching && this.search && !this.search.running && this.search.items.length === 0) {
			this.message.textContent = "Nothing found.";
			children.push(this.message);
		}
		list.replaceChildren(...children);
		const row = list.querySelector<HTMLElement>(".row");
		if (row) {
			const height = row.getBoundingClientRect().height;
			if (height > 0 && Math.abs(height - this.rowHeight) > 0.5) {
				this.rowHeight = height;
				this.schedulePaint();
			}
		}
		this.renderHeader(tab, template);
	}

	private buildRow(item: Item, index: number, cursor: boolean, selection: ReadonlySet<string>, template: string, searching: boolean): HTMLElement {
		const row = document.createElement("div");
		const selected = selection.has(item.key);
		row.className = "row" + (item.folder ? " dir" : "") + (cursor ? " cursor" : "") + (selected ? " multi-selected" : "") + (index % 2 === 1 ? " alt" : "");
		row.dataset.index = String(index);
		row.style.gridTemplateColumns = template;
		if (!item.parent) row.draggable = true;
		for (const column of this.shared.columns) {
			const cell = document.createElement("div");
			cell.className = `cell ${column.id} align-${column.align}`;
			switch (column.id) {
				case "icon":
					cell.appendChild(icon(rowIcon(item.folder)));
					break;
				case "name":
					nameCell(cell, item, searching);
					break;
				case "size":
					if (item.folder && !item.parent && this.sizes.get(item.key) === null) cell.appendChild(computingMark());
					else cell.textContent = this.sizeText(item);
					break;
				case "mtime":
					cell.textContent = item.parent ? "" : formatTime(item.entry.modified);
					break;
			}
			row.appendChild(cell);
		}
		return row;
	}

	private sizeText(item: Item): string {
		if (item.parent) return "";
		if (item.folder) {
			const size = this.sizes.get(item.key);
			if (size === null) return fileList.computing.title;
			return size === undefined ? "<DIR>" : humanSize(size);
		}
		return humanSize(item.entry.size ?? 0);
	}

	private renderHeader(tab: Tab, template: string): void {
		const header = this.el.columns;
		header.style.gridTemplateColumns = template;
		const sort = tab.sort.column || "name";
		const signature = `${template}|${sort}|${!!tab.sort.descending}`;
		if (header.dataset.signature === signature) return;
		header.dataset.signature = signature;
		header.replaceChildren(
			...this.shared.columns.map((column) => {
				const cell = document.createElement("div");
				cell.className = `cell ${column.id} align-${column.align}` + (column.sortable ? " sortable" : "");
				cell.textContent = column.title + (column.id === sort ? (tab.sort.descending ? fileList.sortMark.descending : fileList.sortMark.ascending) : "");
				if (column.sortable) {
					cell.title = `Sort by ${column.title}`;
					cell.addEventListener("click", () => {
						const current = this.folderTab();
						if (!current) return;
						const descending = (current.sort.column || "name") === column.id && !current.sort.descending;
						this.app.workspace.apply({ setTab: { tab: current.id, sort: { column: column.id, descending } } }).catch((error) => console.warn("sort:", error));
					});
				}
				return cell;
			}),
		);
	}

	/** reveal scrolls the row at index into sight. */
	reveal(index: number): void {
		const list = this.el.list;
		const top = index * this.rowHeight;
		const bottom = top + this.rowHeight;
		if (top < list.scrollTop) list.scrollTop = top;
		else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
	}

	// --- the cursor and the selection ----------------------------------------

	/** setCursor puts the cursor on a row, in sight. */
	setCursor(key: string | null): void {
		const view = this.view();
		if (!view) return;
		view.cursor = key;
		const at = key === null ? undefined : this.index.get(key);
		if (at !== undefined) this.reveal(at);
		this.paint();
		const item = at === undefined ? undefined : this.rows[at];
		this.app.hooks.cursorMoved?.(this.id, item && !item.parent ? this.placeOf(item) : null);
	}

	/** moveCursor moves the cursor by delta rows; extend selects from the anchor to it, as Shift does. */
	moveCursor(delta: number, extend = false): void {
		if (this.rows.length === 0) return;
		const next = clamp(this.cursorIndex() + delta, this.rows.length);
		this.cursorTo(next, extend);
	}

	cursorTo(index: number, extend = false): void {
		const view = this.view();
		if (!view || this.rows.length === 0) return;
		const next = clamp(index, this.rows.length);
		if (extend) {
			const from = view.anchor !== null ? this.index.get(view.anchor) : undefined;
			const start = from ?? this.cursorIndex();
			if (view.anchor === null) view.anchor = this.rows[start].key;
			view.selection = new Set(range(this.rows, start, next));
		}
		this.setCursor(this.rows[next].key);
	}

	/** click is a click on a row: Ctrl adds or takes it out of the selection, Shift selects from the anchor, else the selection goes. */
	click(index: number, event: MouseEvent): void {
		const view = this.view();
		const item = this.rows[index];
		if (!view || !item) return;
		if (!item.parent) {
			if (event.ctrlKey || event.metaKey) {
				toggle(view.selection, item.key);
				view.anchor = item.key;
			} else if (event.shiftKey) {
				const from = view.anchor !== null ? this.index.get(view.anchor) : undefined;
				if (view.anchor === null || from === undefined) view.anchor = item.key;
				view.selection = new Set(range(this.rows, from ?? index, index));
			} else {
				view.selection.clear();
				view.anchor = item.key;
			}
		}
		this.setCursor(item.key);
	}

	selectAll(): void {
		const view = this.view();
		if (!view) return;
		view.selection = selectAll(this.rows);
		this.paint();
	}

	/** typeSearch takes a typed character: the cursor goes to the first name starting with what was typed. */
	typeSearch(character: string): void {
		const found = match(this.rows, this.typed.add(character));
		if (found !== null) this.setCursor(found);
	}

	/** clearSelection forgets the selection of what the pane shows (after the entries were acted on). */
	clearSelection(): void {
		const view = this.view();
		if (!view) return;
		view.selection.clear();
		this.paint();
	}
}

function spacer(height: number): HTMLElement {
	const element = document.createElement("div");
	element.className = "list-spacer";
	element.style.height = height + "px";
	return element;
}

const icons = new Map<string, SVGSVGElement>();

/** icon is a row's icon (a sprite icon's ID), cloned from one made once. */
function icon(name: string): Node {
	let made = icons.get(name);
	if (!made) {
		made = glyph(name);
		icons.set(name, made);
	}
	return made.cloneNode(true);
}

/** computingMark is a folder's size being counted: the gauge, its words its tooltip and accessible name. */
function computingMark(): Node {
	const mark = document.createElement("span");
	mark.className = "computing";
	mark.title = fileList.computing.title;
	mark.setAttribute("role", "img");
	mark.setAttribute("aria-label", fileList.computing.title);
	mark.appendChild(icon(fileList.computing.icon));
	return mark;
}

function nameCell(cell: HTMLElement, item: Item, searching: boolean): void {
	if (searching && item.found) {
		cell.classList.add("search-relpath");
		cell.textContent = item.key;
		cell.title = item.key;
		return;
	}
	const entry = item.entry;
	if (entry.kind === "link" && entry.target) {
		cell.textContent = entry.name + "  ";
		const target = icon(fileList.link.icon) as SVGSVGElement;
		target.style.cssText = "display:inline-block;width:11px;height:11px;vertical-align:-1px";
		cell.appendChild(target);
		const tail = document.createElement("span");
		tail.textContent = entry.target;
		tail.style.cssText = "opacity:0.6;font-style:italic;font-size:calc(11px * var(--text-scale))";
		cell.appendChild(tail);
		cell.title = `${entry.name} → ${entry.target}`;
		return;
	}
	cell.textContent = entry.name;
}
