// What the panes do with entries: open, copy, move, delete, make, rename,
// clone, link, unpack, stash, bookmark, describe, launch; and the menus
// that offer it (an entry's, a folder's).

import { other, type PaneID } from "../app.ts";
import type { JobRequest, Place } from "../commanderapi.ts";
import { confirm, failed, info, input } from "../dialogs.ts";
import * as places from "../places.ts";
import type { Item } from "./entries.ts";
import { formatPermissions, formatTime, humanSize, label } from "./format.ts";
import { separator, showMenu, type MenuItem } from "./menu.ts";
import { confirmOp } from "./opdialogs.ts";
import type { PaneView } from "./pane.ts";
import { isArchive, Settings } from "./rules.ts";
import { apply, type Shared } from "./shared.ts";

/** Actions acts for both panes. */
export class Actions {
	constructor(private shared: Shared) {}

	private get app() {
		return this.shared.app;
	}

	private pane(id: PaneID): PaneView {
		return this.shared.pane(id);
	}

	private settings(): Readonly<Record<string, string>> {
		return this.app.workspace.state?.settings ?? {};
	}

	// --- moving around -----------------------------------------------------

	/** navigate shows a place in a pane's tab. */
	navigate(id: PaneID, place: Place): void {
		const tab = this.pane(id).folderTab();
		if (tab) void apply(this.app, "Navigate", { navigate: { tab: tab.id, place } });
	}

	/** up shows the folder's parent (out of an archive at its root). */
	up(id: PaneID): void {
		const tab = this.pane(id).folderTab();
		if (tab && places.parent(tab.place)) void apply(this.app, "Up", { up: tab.id });
	}

	back(id: PaneID): void {
		const tab = this.pane(id).folderTab();
		if (tab && (tab.historyIndex ?? 0) > 0) void apply(this.app, "Back", { back: tab.id });
	}

	forward(id: PaneID): void {
		const tab = this.pane(id).folderTab();
		if (tab && (tab.historyIndex ?? 0) < (tab.history?.length ?? 0) - 1) void apply(this.app, "Forward", { forward: tab.id });
	}

	/** home shows the daemon's user's home folder. */
	async home(id: PaneID): Promise<void> {
		try {
			this.navigate(id, await this.app.api.files.Home());
		} catch (error) {
			await failed("Home", error);
		}
	}

	/** open opens a row: a folder (or ".."), an archive as a folder, a search's result in its folder, a file as the settings say. */
	async open(id: PaneID, item: Item | undefined): Promise<void> {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!item || !folder) return;
		if (item.parent) return this.up(id);
		const place = pane.placeOf(item);
		if (item.folder) return this.navigate(id, place);
		if (item.found) {
			// a search's file: show its folder, the cursor on it
			const up = places.parent(place);
			const tab = pane.folderTab();
			if (up && tab) {
				pane.expect(tab.id, up, item.entry.name);
				this.navigate(id, up);
			}
			return;
		}
		// an archive opens as a folder on the disk or on a connection; one
		// inside an archive does nothing (one archive level for now)
		if (isArchive(item.entry.name, await this.shared.archives())) {
			if (!place.archive) return this.navigate(id, places.archiveRoot(place));
			return;
		}
		this.openFile(id, place);
	}

	/** openFile opens a file with the system's program when the settings say so (on the disk), else in the viewer. */
	openFile(id: PaneID, place: Place): void {
		if (this.settings()[Settings.doubleClickOpens] === "true" && places.onDisk(place)) {
			this.launch("open", [place]);
			return;
		}
		this.app.hooks.openViewer?.(id, place);
	}

	/** view shows the file at the cursor in the quick viewer (F3, Ctrl+Q). */
	view(id: PaneID): void {
		const pane = this.pane(id);
		const item = pane.cursorItem();
		if (!item || item.parent || item.folder) return;
		this.app.hooks.openViewer?.(id, pane.placeOf(item));
	}

	/** edit opens the file at the cursor in the editor the settings name (F4). */
	edit(id: PaneID): void {
		const pane = this.pane(id);
		const items = pane.targets().filter((item) => !item.folder);
		if (items.length) this.launch("editor", items.map((item) => pane.placeOf(item)));
	}

	/** openIn opens the folder at the cursor in a new tab of a pane (Ctrl+Left / Ctrl+Right). */
	openIn(id: PaneID, into: PaneID): void {
		const pane = this.pane(id);
		const item = pane.cursorItem();
		if (!item || item.parent || !item.folder) return;
		this.newTab(into, pane.placeOf(item));
	}

	// --- tabs --------------------------------------------------------------

	/** newTab opens a folder tab at the end of a pane, shown: at place, else where the pane's tab is, else home. */
	async newTab(id: PaneID, place?: Place): Promise<void> {
		let where = place ?? this.pane(id).folder() ?? undefined;
		if (!where) {
			try {
				where = await this.app.api.files.Home();
			} catch (error) {
				return failed("New tab", error);
			}
		}
		await apply(this.app, "New tab", { openTab: { pane: id, place: where, index: -1, activate: true } });
	}

	/** closeTab closes a tab, unless it is pinned. */
	closeTab(tab: string): void {
		const found = this.app.workspace.tab(tab);
		if (!found || found.pinned) return;
		this.app.workspace.apply({ closeTab: tab }).catch((error) => console.debug("close tab:", error));
	}

	/** otherTabs are a pane's tabs but one, the pinned ones aside: what "close others" closes. */
	otherTabs(id: PaneID, tab: string): string[] {
		return (this.app.workspace.pane(id)?.tabs ?? []).filter((one) => one !== tab && !this.app.workspace.tab(one)?.pinned);
	}

	/** closeOthers closes a pane's tabs but one (and the pinned ones). */
	closeOthers(id: PaneID, tab: string): void {
		const others = this.otherTabs(id, tab);
		if (others.length) void apply(this.app, "Close tabs", ...others.map((one) => ({ closeTab: one })));
	}

	/** cycleTab shows the pane's next tab (step 1) or previous (-1), round from the last to the first. */
	cycleTab(id: PaneID, step: 1 | -1): void {
		const pane = this.app.workspace.pane(id);
		const tabs = pane?.tabs ?? [];
		if (tabs.length < 2) return;
		const at = Math.max(0, tabs.indexOf(pane!.active));
		void apply(this.app, "Tab", { activateTab: tabs[(at + step + tabs.length) % tabs.length] });
	}

	/** shiftTab moves the pane's tab one place left (-1) or right (1) in its strip. */
	shiftTab(id: PaneID, step: 1 | -1): void {
		const pane = this.app.workspace.pane(id);
		const tabs = pane?.tabs ?? [];
		const at = pane ? tabs.indexOf(pane.active) : -1;
		const to = at + step;
		if (at < 0 || to < 0 || to >= tabs.length) return;
		void apply(this.app, "Move tab", { moveTab: { tab: pane!.active, pane: id, index: to } });
	}

	/** tabToPane moves the pane's tab to the other pane (into, when it is not this one), shown there with the keys; a
	 * pane keeps its last tab. */
	tabToPane(id: PaneID, into: PaneID): void {
		const pane = this.app.workspace.pane(id);
		if (into === id || !pane || pane.tabs.length <= 1) return;
		void apply(this.app, "Move tab", { moveTab: { tab: pane.active, pane: into, index: -1 } }, { activateTab: pane.active }, { activatePane: into });
	}

	/** terminalTab opens a terminal tab in a pane, in its folder when that is on the disk. */
	terminalTab(id: PaneID, folder?: Place | null): void {
		const where = folder === undefined ? this.pane(id).folder() : folder;
		this.app.hooks.openTerminal?.(id, where && places.onDisk(where) ? where : null);
	}

	// --- jobs --------------------------------------------------------------

	/** start starts a job; one not queued shows its progress dialog (the jobs' part's). */
	async start(request: JobRequest): Promise<boolean> {
		try {
			const job = await this.app.api.jobs.Start(request);
			if (!request.queue) this.app.hooks.showJob?.(job);
			return true;
		} catch (error) {
			await failed(request.kind, error);
			return false;
		}
	}

	/** transfer copies or moves the targets into the other pane's folder, asked with the op-confirm dialog (F5, F6). */
	async transfer(id: PaneID, kind: "copy" | "move"): Promise<void> {
		const pane = this.pane(id);
		const items = pane.targets();
		const target = this.pane(other(id)).folder();
		if (items.length === 0 || !target) return;
		if (kind === "move" && pane.readOnly()) return void info("The folder is read-only: its entries can be copied, not moved.");
		const answer = await confirmOp(kind, label(items.map((item) => item.entry.name)), this.pane(other(id)).display(), () => this.settings());
		if (!answer.action) return;
		const sources = items.map((item) => pane.placeOf(item));
		if (await this.start({ kind, sources, target, excludes: answer.excludes, queue: answer.action === "queue" })) pane.clearSelection();
	}

	/** remove deletes entries: asked with the op-confirm dialog (F8, Delete), or a plain confirmation (the menu). */
	async remove(id: PaneID, items: Item[], plain = false): Promise<void> {
		const pane = this.pane(id);
		if (items.length === 0 || pane.readOnly()) return;
		const what = label(items.map((item) => item.entry.name));
		let queue = false;
		if (plain) {
			if (!(await confirm(`delete ${what}?`))) return;
		} else {
			const answer = await confirmOp("delete", what, "", () => this.settings());
			if (!answer.action) return;
			queue = answer.action === "queue";
		}
		if (await this.start({ kind: "delete", sources: items.map((item) => pane.placeOf(item)), queue })) pane.clearSelection();
	}

	/** clipboard puts the targets in the workspace's clipboard, cut or copied. */
	clipboard(id: PaneID, cut: boolean, items = this.pane(id).targets()): void {
		const pane = this.pane(id);
		if (items.length === 0 || (cut && pane.readOnly())) return;
		void apply(this.app, cut ? "Cut" : "Copy", { setClipboard: { cut, places: items.map((item) => pane.placeOf(item)) } });
	}

	/** paste copies (or moves, when cut) the clipboard's places into the pane's folder; text in it is not the panes'. */
	async paste(id: PaneID): Promise<void> {
		const pane = this.pane(id);
		const target = pane.folder();
		const clipboard = this.app.workspace.state?.clipboard;
		const sources = clipboard?.places ?? [];
		if (!target || sources.length === 0 || pane.readOnly()) return;
		const kind = clipboard?.cut ? "move" : "copy";
		const answer = await confirmOp(kind, label(sources.map((place) => places.base(place))), pane.display(), () => this.settings());
		if (!answer.action) return;
		const started = await this.start({ kind, sources, target, excludes: answer.excludes, queue: answer.action === "queue" });
		// what was cut is gone from where it was: the clipboard is done with it
		if (started && kind === "move") await apply(this.app, "Clipboard", { setClipboard: {} });
	}

	/** unpack copies an archive's content into the pane's folder, in a folder named after it. */
	unpack(id: PaneID, item: Item): void {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder) return;
		const place = pane.placeOf(item);
		const target = pane.readOnly() ? this.pane(other(id)).folder() : folder;
		if (!target) return;
		void this.start({ kind: "unpack", sources: [places.archiveRoot(place)], target });
	}

	// --- making and changing entries ---------------------------------------

	/** make makes a folder (F7) or an empty file in the pane's folder, named in a dialog; the cursor goes on it. */
	async make(id: PaneID, what: "folder" | "file"): Promise<void> {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder || pane.readOnly()) return;
		const name = await input(what === "folder" ? "New folder name" : "New file name");
		if (!name) return;
		try {
			const place = places.child(folder, name);
			if (what === "folder") await this.app.api.files.Mkdir(place);
			else await this.app.api.files.CreateFile(place);
			pane.setCursor(name.split("/")[0]);
		} catch (error) {
			await failed(what === "folder" ? "New folder" : "New file", error);
		}
	}

	/** rename renames the entry at the cursor (F2). */
	async rename(id: PaneID, item = this.pane(id).cursorItem()): Promise<void> {
		const pane = this.pane(id);
		if (!item || item.parent || pane.readOnly()) return;
		const name = await input(`Rename "${item.entry.name}"`, item.entry.name);
		if (!name || name === item.entry.name) return;
		try {
			await this.app.api.files.Rename({ place: pane.placeOf(item), name });
			if (!item.found) pane.setCursor(name);
		} catch (error) {
			await failed("Rename", error);
		}
	}

	/** clone copies each entry beside itself ("report (2).pdf"). */
	async clone(id: PaneID, items = this.pane(id).targets()): Promise<void> {
		const pane = this.pane(id);
		if (pane.readOnly()) return;
		for (const item of items) {
			try {
				await this.app.api.files.Duplicate(pane.placeOf(item));
			} catch (error) {
				return failed("Clone", error);
			}
		}
	}

	/** symlink makes a symbolic link beside each entry, pointing to it, named in a dialog. */
	async symlink(id: PaneID, items = this.pane(id).targets()): Promise<void> {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder || pane.readOnly()) return;
		for (const item of items) {
			const name = await input(`Symbolic link to "${item.entry.name}"`, `${item.entry.name}.link`);
			if (!name) return;
			try {
				await this.app.api.files.Symlink({ place: places.child(folder, name), target: pane.placeOf(item).path });
			} catch (error) {
				return failed("Symbolic link", error);
			}
		}
	}

	// --- the workspace's lists ---------------------------------------------

	stash(id: PaneID, items = this.pane(id).targets()): void {
		const pane = this.pane(id);
		if (items.length) void apply(this.app, "Stash", { addStash: items.map((item) => pane.placeOf(item)) });
	}

	bookmark(place: Place, name: string): void {
		void apply(this.app, "Bookmark", { addBookmark: { name, place } });
	}

	/** note adds a line to the workspace's notes. */
	note(line: string): Promise<boolean> {
		const notes = this.app.workspace.state?.notes ?? "";
		const next = notes ? (notes.endsWith("\n") ? notes + line : notes + "\n" + line) : line;
		return apply(this.app, "Notes", { setNotes: next });
	}

	// --- describing and launching ------------------------------------------

	/** pathText is a place as a person would paste it: the path on the disk, else the folder's display and the name. */
	pathText(id: PaneID, item: Item | null): string {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder) return "";
		const place = item ? pane.placeOf(item) : folder;
		if (places.onDisk(place)) return place.path;
		const display = pane.display().replace(/\/+$/, "");
		return item ? `${display}/${item.key}` : display;
	}

	async copyText(text: string): Promise<void> {
		if (!text) return;
		try {
			await navigator.clipboard.writeText(text);
		} catch (error) {
			await failed("Copy", error);
		}
	}

	/** copyPaths copies the entries' paths (the folder's, with none) as text. */
	copyPaths(id: PaneID, items = this.pane(id).targets()): Promise<void> {
		return this.copyText(items.length ? items.map((item) => this.pathText(id, item)).join("\n") : this.pathText(id, null));
	}

	/** openInTerminal opens the pane's folder in the terminal program (on the disk), else in a terminal tab. */
	openInTerminal(id: PaneID): void {
		const folder = this.pane(id).folder();
		if (folder && places.onDisk(folder)) this.launch("terminal", [folder]);
		else this.terminalTab(id, folder);
	}

	/** openWith are the programs an entry's "open with" offers. */
	openWith(id: PaneID, items: Item[]): MenuItem[] {
		const pane = this.pane(id);
		return [
			{ label: "editor", icon: "icon-edit", run: () => this.launch("editor", items.map((i) => pane.placeOf(i))) },
			{ label: "system default", icon: "icon-file", run: () => this.launch("open", items.map((i) => pane.placeOf(i))) },
			{ label: "quick viewer", icon: "icon-eye", disabled: items.length !== 1, run: () => this.app.hooks.openViewer?.(id, pane.placeOf(items[0]!)) },
		];
	}

	/** launch opens places with a program on the daemon's machine (Desktop.Launch). */
	launch(kind: "editor" | "terminal" | "compare" | "open", where: Place[]): void {
		this.app.api.desktop.Launch({ kind, places: where }).catch((error) => failed(kind === "open" ? "Open" : `Open in ${kind}`, error));
	}

	/** compare compares two entries: the two selected, else the one at the cursor here and the one at the cursor there. */
	compare(id: PaneID): void {
		const pane = this.pane(id);
		const items = pane.targets();
		if (items.length === 2) return this.launch("compare", items.map((item) => pane.placeOf(item)));
		const there = this.pane(other(id));
		const mine = pane.cursorItem();
		const theirs = there.cursorItem();
		const a = mine && !mine.parent ? pane.placeOf(mine) : pane.folder();
		const b = theirs && !theirs.parent ? there.placeOf(theirs) : there.folder();
		if (a && b) this.launch("compare", [a, b]);
	}

	/** properties shows the targets (or the folder) in the properties dialog: Stat, Inspect, and the folders' sizes. */
	async properties(id: PaneID, items = this.pane(id).targets()): Promise<void> {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder) return;
		const wanted: { place: Place; name: string; folder: boolean }[] = items.length
			? items.map((item) => ({ place: pane.placeOf(item), name: item.entry.name, folder: item.folder }))
			: [{ place: folder, name: places.base(folder), folder: true }];
		const dialog = document.getElementById("props-dialog") as HTMLDialogElement;
		const body = document.getElementById("props-body")!;
		const texts: string[] = wanted.map((one) => `Name:        ${one.name}\nPath:        ${one.place.path}\n…`);
		const show = () => (body.textContent = texts.join("\n\n——\n\n"));
		show();
		if (!dialog.open) dialog.showModal();
		await Promise.all(
			wanted.map(async (one, i) => {
				const files = this.app.api.files;
				const [stat, inspection, size] = await Promise.all([
					files.Stat(one.place).catch((error: unknown) => error as Error),
					one.folder ? Promise.resolve(null) : files.Inspect(one.place).catch(() => null),
					one.folder ? files.Size(one.place).catch((error: unknown) => error as Error) : Promise.resolve(null),
				]);
				const lines = [`Name:        ${one.name}`, `Path:        ${places.archivePath(one.place)}`];
				if (stat instanceof Error) {
					lines.push(`Error:       ${stat.message}`);
				} else {
					const kind = stat.kind === "link" ? `Symlink: ${stat.targetKind === "folder" ? "Directory" : "File"}` : stat.kind === "folder" ? "Directory" : stat.kind === "file" ? "File" : "Other";
					lines.push(`Type:        ${kind}`);
					if (inspection?.summary) lines.push(`Kind:        ${inspection.summary}`);
					for (const detail of inspection?.details ?? []) lines.push(`             ${detail}`);
					if (stat.kind === "link") lines.push(`Target:      ${stat.target || "(unresolved)"}`);
					if (size instanceof Error) lines.push(`Size:        (error: ${size.message})`);
					else if (size) lines.push(`Size:        ${humanSize(size.bytes)}  (${size.files} file(s), ${size.folders} dir(s))`);
					else lines.push(`Size:        ${humanSize(stat.size ?? 0)} (${stat.size ?? 0} bytes)`);
					lines.push(`Owner:       ${stat.owner || "—"}`, `Group:       ${stat.group || "—"}`);
					lines.push(`Created:     ${formatTime(stat.created) || "—"}`, `Modified:    ${formatTime(stat.modified) || "—"}`);
					lines.push(stat.attributes ? `Attrs:       ${stat.attributes}` : `Permissions: ${formatPermissions(stat.mode ?? 0)}`);
				}
				texts[i] = lines.join("\n");
				if (dialog.open) show();
			}),
		);
	}

	// --- menus -------------------------------------------------------------

	/** rowMenu is an entry's menu; it acts on the selection when the entry is in it, else on the entry. */
	rowMenu(id: PaneID, item: Item, x: number, y: number): void {
		const pane = this.pane(id);
		const view = pane.view();
		const items = view && view.selection.has(item.key) ? pane.targets() : [item];
		const one = items.length === 1;
		const readOnly = pane.readOnly();
		const place = pane.placeOf(item);
		const archive = one && this.unpackable(id, item);
		const clipboard = this.app.workspace.state?.clipboard?.places ?? [];
		const there = other(id);
		const menu: MenuItem[] = [
			{ label: "in new tab here", icon: "icon-tab-new", disabled: !(one && item.folder), run: () => void this.newTab(id, place) },
			{ label: "in new tab there", icon: "icon-tab-new", disabled: !(one && item.folder), run: () => void this.newTab(there, place) },
			{ label: "open with", icon: "icon-gear", disabled: item.folder, children: this.openWith(id, items) },
			{ label: "unpack", icon: "icon-pack", disabled: !archive, run: () => this.unpack(id, item) },
			separator,
			{ label: "copy path", icon: "icon-copy", run: () => void this.copyPaths(id, items) },
			...(item.entry.kind === "link" && one
				? [{ label: "copy target path", icon: "icon-target", run: () => void this.copyText(item.entry.target ?? "") }]
				: []),
			{ label: "bookmark", icon: "icon-bookmarks", disabled: !(one && item.folder), run: () => this.bookmark(place, item.entry.name) },
			{ label: "stash", icon: "icon-stash", run: () => this.stash(id, items) },
			{ label: "note", icon: "icon-form-edit", run: () => this.note(items.map((i) => this.pathText(id, i)).join("\n")) },
			{
				label: "sync", icon: "icon-sync", disabled: !(one && item.folder && this.pane(there).folder()),
				run: () => this.app.hooks.newPairing?.(place, this.pane(there).folder()!),
			},
			separator,
			{ label: "delete", icon: "icon-trash", disabled: readOnly, run: () => void this.remove(id, items, true) },
			{ label: "rename", icon: "icon-edit", disabled: readOnly || !one, run: () => void this.rename(id, item) },
			{ label: "clone", icon: "icon-clone", disabled: readOnly, run: () => void this.clone(id, items) },
			{ label: "sym-link", icon: "icon-link", disabled: readOnly, run: () => void this.symlink(id, items) },
			separator,
			{ label: "cut", icon: "icon-cut", disabled: readOnly, run: () => this.clipboard(id, true, items) },
			{ label: "copy", icon: "icon-copy", run: () => this.clipboard(id, false, items) },
			{ label: "paste", icon: "icon-paste", disabled: readOnly || clipboard.length === 0, run: () => void this.paste(id) },
			separator,
			{ label: "terminal here", icon: "icon-terminal", disabled: !(one && item.folder), run: () => this.terminalTab(id, place) },
			{ label: "compare", icon: "icon-compare", disabled: items.length > 2, run: () => this.compare(id) },
			{ label: "properties", icon: "icon-info", run: () => void this.properties(id, items) },
		];
		showMenu(x, y, menu);
	}

	/** folderMenu is the menu of the list's empty space: the folder's. */
	folderMenu(id: PaneID, x: number, y: number): void {
		const pane = this.pane(id);
		const folder = pane.folder();
		if (!folder) return;
		const readOnly = pane.readOnly();
		const clipboard = this.app.workspace.state?.clipboard?.places ?? [];
		showMenu(x, y, [
			{ label: "paste", icon: "icon-paste", disabled: readOnly || clipboard.length === 0, run: () => void this.paste(id) },
			separator,
			{ label: "new folder", icon: "icon-folder-new", disabled: readOnly, run: () => void this.make(id, "folder") },
			{ label: "new file", icon: "icon-file-new", disabled: readOnly, run: () => void this.make(id, "file") },
			separator,
			{ label: "open in terminal", icon: "icon-terminal", disabled: !places.onDisk(folder), run: () => this.launch("terminal", [folder]) },
			{ label: "terminal tab here", icon: "icon-terminal", run: () => this.terminalTab(id, folder) },
			{ label: "copy path", icon: "icon-copy", run: () => void this.copyText(this.pathText(id, null)) },
			{ label: "properties", icon: "icon-info", run: () => void this.properties(id, []) },
			{ label: "refresh", icon: "icon-refresh", run: () => pane.refresh() },
		]);
	}

	/** unpackable tells whether an entry is an archive the unpack takes: a file, not inside an archive (one archive level for now). */
	unpackable(id: PaneID, item: Item | undefined): boolean {
		if (!item || item.parent || item.folder || this.pane(id).placeOf(item).archive) return false;
		return this.archiveNow(item.entry.name);
	}

	private archiveList: string[] = [];

	/** archiveNow tells from the extensions known by now whether a name is an archive's (menus cannot wait). */
	private archiveNow(name: string): boolean {
		void this.shared.archives().then((list) => (this.archiveList = list));
		return isArchive(name, this.archiveList);
	}
}
