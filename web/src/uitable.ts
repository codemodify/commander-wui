// The page's buttons and menus as data: the buttons the code makes (the
// ones index.html holds carry data-ui attributes instead), the toolbar's
// and the footer's order, the menus' items, the dialogs the code makes,
// and the names of the conditions under which a button shows, is dimmed or
// lit. The code builds them from here (their icons, words and order) and
// gives each its handler; contract/generate reads this, keytable.ts and
// index.html into contract/contract.json, what the desktop and terminal UIs
// are held to. An ID is stable: the other UIs name their widgets by it. No
// DOM here.

/** Where a button is: a part of the page, a menu's ("menu:bookmarks"), a dialog's ("dialog:opsQueue"). */
export type Where =
	| "header" | "stash" | "tabRow" | "tab" | "pathRow" | "toolbar" | "filterRow" | "searchRow" | "list" | "overlay"
	| "quickViewer" | "footer" | `menu:${string}` | `dialog:${string}`;

/** ButtonDef is a button, or a mark (an icon that does nothing when clicked: kind "mark"). */
export interface ButtonDef {
	readonly where: Where;
	readonly kind?: "button" | "toggle" | "mark";
	/** icon is a sprite icon's ID; iconWhen another one while a condition holds. */
	readonly icon?: string;
	readonly iconWhen?: Readonly<Record<string, string>>;
	readonly emoji?: string;
	/** text is the words on the button; title its tooltip ("{name}" stands for what it is about). */
	readonly text?: string;
	readonly title: string;
	/** action is what it does: keytable.ts's Action or MenuAction where one is the same, else a name of its own. */
	readonly action?: string;
	/** shows is the condition the button shows under (always, when absent); dimmed the ones it is dimmed under; lit the one it is lit under. */
	readonly shows?: string;
	readonly dimmed?: readonly string[];
	readonly lit?: string;
	readonly color?: "green";
}

/** conditions are the names a button's or a menu item's shows, dimmed and lit use, and what each means. */
export const conditions: Readonly<Record<string, string>> = {
	overflow: "the pane's tabs do not all fit the tab row",
	windows: "the daemon's machine runs Windows",
	readOnly: "the pane's folder takes no changes (an archive, a read-only source)",
	nothingToPaste: "the clipboard holds no places",
	noBack: "the tab's history has nothing behind",
	noForward: "the tab's history has nothing ahead",
	atRoot: "the folder has no parent",
	pinned: "the tab is pinned",
	notPinned: "the tab is not pinned",
	folder: "the place is a folder",
	filterOpen: "the pane's filter row is open",
	searchOpen: "the pane's search row is open",
	hiddenShown: "the pane shows hidden files",
	matchCase: "the search matches case",
	keysCaptured: "the page takes the keys (the web only)",
	connected: "the UI is connected to commanderd",
	jobsBusy: "a job plans, runs or asks",
	syncBusy: "a sync job runs",
	jobRunning: "the job runs",
	jobPaused: "the job is paused, or can resume",
	jobActive: "the job plans, runs or asks, or is paused",
	jobIdle: "the job neither plans, runs nor asks, nor is paused",
	jobNotQueued: "the job is not waiting in the queue",
	jobEnded: "the job ended (done, failed or cancelled)",
	jobNotEnded: "the job has not ended",
	syncRunning: "the sync job's last job plans or runs",
	syncPaused: "the sync job's last job is paused",
	syncIdle: "the sync job's last job neither plans, runs nor is paused",
	syncEnabled: "the sync job runs on its schedule",
	nothingQueued: "no job waits in the queue",
	notHttp: "the scheme is not HTTP(S): the daemon downloads over HTTP(S) only",
	hasCode: "the question carries a code to type elsewhere",
	notOne: "more than one entry, or none, is chosen",
	notOneFolder: "the entries chosen are not one folder",
	isFolder: "the entry is a folder",
	notArchive: "the entry is not an archive the unpack takes",
	isLink: "one entry is chosen, a symbolic link",
	noOtherFolder: "the other pane shows no folder",
	moreThanTwo: "more than two entries are chosen",
	notOnDisk: "the folder is not on the daemon's disk",
	noOtherTabs: "the pane has no other tab",
	oneTab: "the pane has one tab",
	notBookmarked: "the tab shows a folder that is not bookmarked",
	noFolder: "the pane shows no folder",
	nothingChosen: "no entry is chosen",
	notWritable: "the pane shows no folder, or one that takes no changes",
	notTerminal: "the pane does not show a terminal",
	terminalHasNoKeys: "no terminal has the keyboard",
	noSelection: "the terminal has no selected text",
	noPlaces: "no places were dropped or chosen",
	notRemote: "the terminal is not on an SSH host",
	noSftp: "there is no SFTP source (an SSH host then only opens a terminal)",
	renaming: "Rename… was pressed: the new name is asked for",
	alwaysHidden: "never shown (kept for the old UI's markup)",
};

/** buttons are the buttons the code makes, by ID. */
export const buttons = {
	// the tabs
	"tab.close": { where: "tab", icon: "icon-close", title: "Close tab", action: "closeTab", shows: "notPinned" },
	"tab.pinned": { where: "tab", kind: "mark", emoji: "📌", title: "Pinned", shows: "pinned" },

	// the stash
	"stash.chip": { where: "stash", kind: "mark", icon: "icon-file", iconWhen: { folder: "icon-folder" }, title: "{place}" },
	"stash.remove": { where: "stash", text: "×", title: "Remove from stash", action: "unstash" },

	// a pane's toolbar (its order: toolbar)
	"toolbar.disks": { where: "toolbar", icon: "icon-disks", title: "List all disks", action: "disks", shows: "windows" },
	"toolbar.home": { where: "toolbar", icon: "icon-home", title: "Home", action: "home" },
	"toolbar.properties": { where: "toolbar", icon: "icon-info", title: "Properties", action: "properties" },
	"toolbar.mkdir": { where: "toolbar", icon: "icon-folder-new", title: "Create folder", action: "mkdir", dimmed: ["readOnly"] },
	"toolbar.newFile": { where: "toolbar", icon: "icon-file-new", title: "Create file", action: "newFile", dimmed: ["readOnly"] },
	"toolbar.delete": { where: "toolbar", icon: "icon-trash", title: "Delete", action: "delete", dimmed: ["readOnly"] },
	"toolbar.clone": { where: "toolbar", icon: "icon-clone", title: "Clone", action: "clone", dimmed: ["readOnly"] },
	"toolbar.symlink": { where: "toolbar", icon: "icon-link", title: "Symbolic Link", action: "symlink", dimmed: ["readOnly"] },
	"toolbar.cut": { where: "toolbar", icon: "icon-cut", title: "Cut", action: "clipCut", dimmed: ["readOnly"] },
	"toolbar.copy": { where: "toolbar", icon: "icon-copy", title: "Copy", action: "clipCopy" },
	"toolbar.paste": { where: "toolbar", icon: "icon-paste", title: "Paste", action: "paste", dimmed: ["readOnly", "nothingToPaste"] },
	"toolbar.filter": { where: "toolbar", kind: "toggle", icon: "icon-funnel", title: "Filter Bar", action: "filter", lit: "filterOpen" },
	"toolbar.hidden": { where: "toolbar", kind: "toggle", icon: "icon-eye-off", iconWhen: { hiddenShown: "icon-eye" }, title: "Hidden Files", action: "hidden", lit: "hiddenShown" },
	"toolbar.search": { where: "toolbar", kind: "toggle", icon: "icon-search", title: "Search Bar", action: "search", lit: "searchOpen" },
	"toolbar.terminal": { where: "toolbar", icon: "icon-terminal", title: "Open in Terminal", action: "openInTerminal" },

	// the footer (its order and words: footer)
	"footer.F1": { where: "footer", text: "F1 Props", title: "F1 — Props", action: "properties" },
	"footer.F2": { where: "footer", text: "F2 Rename", title: "F2 — Rename", action: "rename" },
	"footer.F3": { where: "footer", text: "F3 View", title: "F3 — View", action: "view" },
	"footer.F4": { where: "footer", text: "F4 Edit", title: "F4 — Edit", action: "edit" },
	"footer.F5": { where: "footer", text: "F5 Copy", title: "F5 — Copy", action: "copy" },
	"footer.F6": { where: "footer", text: "F6 Move", title: "F6 — Move", action: "move" },
	"footer.F7": { where: "footer", text: "F7 MkDir", title: "F7 — MkDir", action: "mkdir" },
	"footer.F8": { where: "footer", text: "F8 Delete", title: "F8 — Delete", action: "delete" },
	"footer.F9": { where: "footer", text: "F9 Ops Q", title: "F9 — Ops Q", action: "jobs" },
	"footer.F10": { where: "footer", text: "F10 Sync Jobs", title: "F10 — Sync Jobs", action: "pairings" },
	"footer.opsDot": { where: "footer", kind: "mark", title: "No operations running", lit: "jobsBusy" },
	"footer.syncDot": { where: "footer", kind: "mark", title: "No sync job running", lit: "syncBusy" },

	// menus' row buttons
	"bookmarks.remove": { where: "menu:bookmarks", icon: "icon-close", title: "Remove bookmark", action: "removeBookmark" },
	"stash.list.remove": { where: "menu:stash", icon: "icon-close", title: "Remove from stash", action: "unstash" },
	"connections.edit": { where: "menu:connections", icon: "icon-form-edit", title: "edit", action: "editConnection" },
	"connections.remove": { where: "menu:connections", icon: "icon-trash", title: "remove", action: "removeConnection" },
	"connections.internalTerminal": { where: "menu:connections", icon: "icon-play", text: "int", color: "green", title: "Open in internal terminal (new tab)", action: "sshTerminal" },

	// the dialogs' buttons the code makes
	"opsQueue.pause": { where: "dialog:opsQueue", icon: "icon-pause", title: "Pause", action: "pauseJob", shows: "jobRunning" },
	"opsQueue.resume": { where: "dialog:opsQueue", icon: "icon-play", title: "Resume", action: "resumeJob", shows: "jobPaused" },
	"opsQueue.details": { where: "dialog:opsQueue", icon: "icon-info", title: "Details", action: "jobDetails", shows: "jobActive" },
	"opsQueue.run": { where: "dialog:opsQueue", icon: "icon-play", title: "Run", action: "runJob", shows: "jobIdle", dimmed: ["jobNotQueued"] },
	"opsQueue.remove": { where: "dialog:opsQueue", icon: "icon-trash", title: "Remove", action: "forgetJob", shows: "jobEnded" },
	"opsQueue.cancel": { where: "dialog:opsQueue", icon: "icon-trash", title: "Cancel", action: "cancelJob", shows: "jobNotEnded" },
	"syncJobs.pause": { where: "dialog:syncJobs", icon: "icon-pause", title: "Pause", action: "pauseJob", shows: "syncRunning" },
	"syncJobs.resume": { where: "dialog:syncJobs", icon: "icon-play", title: "Resume", action: "resumeJob", shows: "syncPaused" },
	"syncJobs.runNow": { where: "dialog:syncJobs", icon: "icon-play", title: "Run now", action: "runSync", shows: "syncIdle" },
	"syncJobs.edit": { where: "dialog:syncJobs", icon: "icon-edit", title: "Edit", action: "editSync" },
	"syncJobs.remove": { where: "dialog:syncJobs", icon: "icon-trash", title: "Remove", action: "removeSync" },
	"syncJobs.enabled": { where: "dialog:syncJobs", kind: "toggle", title: "enabled — click to pause the scheduler for this job", action: "toggleSync", lit: "syncEnabled" },
	"syncJobs.new": { where: "dialog:syncJobs", icon: "icon-sync", text: "New…", title: "Sync the active pane's folder into the other pane's", action: "newSync" },
	"settings.removeGroup": { where: "dialog:settings", icon: "icon-trash", title: "Remove {group}", action: "removeGroup" },
	"connectionEditor.deleteEntry": { where: "dialog:connectionEditor", text: "Delete entry", title: "Delete entry", action: "deleteEntry" },
	"question.x": { where: "dialog:question", icon: "icon-close", title: "Close", action: "close" },
	"question.copyCode": { where: "dialog:question", icon: "icon-copy", title: "Copy the code", action: "copyCode", shows: "hasCode" },
	"question.ok": { where: "dialog:question", text: "OK", title: "OK", action: "ok" },
	"question.cancel": { where: "dialog:question", text: "Cancel", title: "Cancel", action: "cancel" },
} as const satisfies Record<string, ButtonDef>;

export type ButtonID = keyof typeof buttons;

/** button is a button's definition. */
export function button(id: ButtonID): ButtonDef {
	return buttons[id];
}

/** ToolbarID is a toolbar button's ID. */
export type ToolbarID = Extract<ButtonID, `toolbar.${string}`>;

/** toolbar is the pane toolbar's order: "|" a separator, " " the space that pushes the rest right. */
export const toolbar: readonly (ToolbarID | "|" | " ")[] = [
	"toolbar.disks", "toolbar.home", "toolbar.properties",
	"|", "toolbar.mkdir", "toolbar.newFile",
	"|", "toolbar.delete", "toolbar.clone", "toolbar.symlink",
	"|", "toolbar.cut", "toolbar.copy", "toolbar.paste",
	" ", "toolbar.filter", "toolbar.hidden", "toolbar.search", "toolbar.terminal",
];

/** FooterID is a footer button's ID. */
export type FooterID = Extract<ButtonID, `footer.F${number}`>;

/** footer are the footer's shortcuts, in order: the key and the label (F9 and F10 sit on the right, each with a dot). */
export const footer: readonly { readonly id: FooterID; readonly key: string; readonly label: string }[] = [
	{ id: "footer.F1", key: "F1", label: "Props" },
	{ id: "footer.F2", key: "F2", label: "Rename" },
	{ id: "footer.F3", key: "F3", label: "View" },
	{ id: "footer.F4", key: "F4", label: "Edit" },
	{ id: "footer.F5", key: "F5", label: "Copy" },
	{ id: "footer.F6", key: "F6", label: "Move" },
	{ id: "footer.F7", key: "F7", label: "MkDir" },
	{ id: "footer.F8", key: "F8", label: "Delete" },
	{ id: "footer.F9", key: "F9", label: "Ops Q" },
	{ id: "footer.F10", key: "F10", label: "Sync Jobs" },
];

/** MenuItemDef is a menu's item: its ID (unique in its menu), words, icon, letter, submenu. */
export interface MenuItemDef {
	readonly id: string;
	readonly label: string;
	readonly icon?: string;
	readonly emoji?: string;
	readonly key?: string;
	readonly children?: readonly MenuItemDef[];
	/** submenu names the menu its children are (the code fills it). */
	readonly submenu?: string;
	readonly shows?: string;
	readonly dimmed?: readonly string[];
	/** labelWhen is another label while a condition holds. */
	readonly labelWhen?: Readonly<Record<string, string>>;
}

/** MenuDef is a menu: what opens it, its fixed items ("-" a separator), and the entries it lists after them (bookmarks, tabs…). */
export interface MenuDef {
	readonly title: string;
	readonly opens: string;
	/** letters names the keytable.ts letter menu whose items come first. */
	readonly letters?: string;
	readonly items: readonly (MenuItemDef | "-")[];
	/** entries are the rows the menu lists from the workspace or the daemon, and the buttons each row has. */
	readonly entries?: string;
	readonly entryButtons?: readonly ButtonID[];
}

/** menus are the page's menus, by ID (the letter menus' items are keytable.ts's). */
export const menus = {
	row: {
		title: "an entry's menu", opens: "right click on an entry; Shift+F10",
		items: [
			{ id: "newTabHere", label: "in new tab here", icon: "icon-tab-new", dimmed: ["notOneFolder"] },
			{ id: "newTabThere", label: "in new tab there", icon: "icon-tab-new", dimmed: ["notOneFolder"] },
			{ id: "openWith", label: "open with", icon: "icon-gear", dimmed: ["isFolder"], submenu: "openWith" },
			{ id: "unpack", label: "unpack", icon: "icon-pack", dimmed: ["notArchive"] },
			"-",
			{ id: "copyPath", label: "copy path", icon: "icon-copy" },
			{ id: "copyTargetPath", label: "copy target path", icon: "icon-target", shows: "isLink" },
			{ id: "bookmark", label: "bookmark", icon: "icon-bookmarks", dimmed: ["notOneFolder"] },
			{ id: "stash", label: "stash", icon: "icon-stash" },
			{ id: "note", label: "note", icon: "icon-form-edit" },
			{ id: "sync", label: "sync", icon: "icon-sync", dimmed: ["notOneFolder", "noOtherFolder"] },
			"-",
			{ id: "delete", label: "delete", icon: "icon-trash", dimmed: ["readOnly"] },
			{ id: "rename", label: "rename", icon: "icon-edit", dimmed: ["readOnly", "notOne"] },
			{ id: "clone", label: "clone", icon: "icon-clone", dimmed: ["readOnly"] },
			{ id: "symlink", label: "sym-link", icon: "icon-link", dimmed: ["readOnly"] },
			"-",
			{ id: "cut", label: "cut", icon: "icon-cut", dimmed: ["readOnly"] },
			{ id: "copy", label: "copy", icon: "icon-copy" },
			{ id: "paste", label: "paste", icon: "icon-paste", dimmed: ["readOnly", "nothingToPaste"] },
			"-",
			{ id: "terminalHere", label: "terminal here", icon: "icon-terminal", dimmed: ["notOneFolder"] },
			{ id: "compare", label: "compare", icon: "icon-compare", dimmed: ["moreThanTwo"] },
			{ id: "properties", label: "properties", icon: "icon-info" },
		],
	},
	openWith: {
		title: "open with", opens: "the entry menu's open with; Ctrl+Shift+F then O then W",
		items: [
			{ id: "editor", label: "editor", icon: "icon-edit" },
			{ id: "systemDefault", label: "system default", icon: "icon-file" },
			{ id: "quickViewer", label: "quick viewer", icon: "icon-eye", dimmed: ["notOne"] },
		],
	},
	folder: {
		title: "the folder's menu", opens: "right click on the list's empty space; Shift+F10 on ..",
		items: [
			{ id: "paste", label: "paste", icon: "icon-paste", dimmed: ["readOnly", "nothingToPaste"] },
			"-",
			{ id: "newFolder", label: "new folder", icon: "icon-folder-new", dimmed: ["readOnly"] },
			{ id: "newFile", label: "new file", icon: "icon-file-new", dimmed: ["readOnly"] },
			"-",
			{ id: "openInTerminal", label: "open in terminal", icon: "icon-terminal", dimmed: ["notOnDisk"] },
			{ id: "terminalTab", label: "terminal tab here", icon: "icon-terminal" },
			{ id: "copyPath", label: "copy path", icon: "icon-copy" },
			{ id: "properties", label: "properties", icon: "icon-info" },
			{ id: "refresh", label: "refresh", icon: "icon-refresh" },
		],
	},
	tab: {
		title: "a tab's menu", opens: "right click on a tab; Ctrl+Shift+F10",
		items: [
			{ id: "close", label: "close", icon: "icon-close", dimmed: ["pinned"] },
			{ id: "closeOthers", label: "close others", icon: "icon-close", dimmed: ["noOtherTabs"] },
			"-",
			{ id: "pin", label: "pin", emoji: "📌", labelWhen: { pinned: "unpin" } },
			{ id: "rename", label: "rename", icon: "icon-edit" },
			{
				id: "clone", label: "clone", icon: "icon-clone", shows: "folder",
				children: [
					{ id: "tabHere", label: "tab here", icon: "icon-tab-new" },
					{ id: "tabThere", label: "tab there", icon: "icon-tab-new" },
				],
			},
			{ id: "toOtherPane", label: "move to other pane", icon: "icon-arrow-right", dimmed: ["oneTab"] },
			{ id: "bookmark", label: "bookmark", icon: "icon-bookmarks", shows: "notBookmarked" },
		],
	},
	newTab: {
		title: "a new tab's kind", opens: "right click on New Tab",
		items: [
			{ id: "fileTab", label: "file tab", icon: "icon-folder" },
			{ id: "terminalTab", label: "terminal tab", icon: "icon-terminal" },
		],
	},
	path: {
		title: "the path's menu", opens: "right click on the path",
		items: [
			{ id: "copy", label: "copy", icon: "icon-copy", dimmed: ["noFolder"] },
			{ id: "cdInto", label: "CD into…", icon: "icon-folder" },
		],
	},
	history: {
		title: "the folder history", opens: "right click on (or hold) Back or Forward; Ctrl+H",
		items: [], entries: "the places behind (Back, Ctrl+H) or ahead (Forward); one goes there",
	},
	allTabs: {
		title: "all tabs", opens: "All tabs; Ctrl+Shift+L",
		items: [], entries: "the pane's tabs; one is shown",
	},
	bookmarks: {
		title: "bookmarks", opens: "Bookmarks; Ctrl+B", letters: "Ctrl+B",
		items: [], entries: "the bookmarks; one opens in a new tab", entryButtons: ["bookmarks.remove"],
	},
	go: { title: "go", opens: "Ctrl+G", letters: "Ctrl+G", items: [] },
	commands: { title: "commands", opens: "Ctrl+Shift+F", letters: "Ctrl+Shift+F", items: [] },
	stash: {
		title: "the stash", opens: "Ctrl+Shift+F then M then V",
		items: [], entries: "the stashed places; one is shown in the pane (its folder, the cursor on it)", entryButtons: ["stash.list.remove"],
	},
	disks: {
		title: "the disks", opens: "List all disks (Windows)",
		items: [], entries: "the daemon's volumes; one is shown",
	},
	connections: {
		title: "connections", opens: "Connections Manager; Ctrl+N",
		items: [
			{ id: "thisPC", label: "This PC", icon: "icon-disks", submenu: "volumes" },
			{ id: "ssh", label: "SSH", icon: "icon-ssh", submenu: "hosts" },
			"-",
			{ id: "localTerminal", label: "Local Terminal", icon: "icon-terminal" },
			"-",
		],
		entries: "the sources plugins bring (SFTP, FTP, S3…), each a submenu: its saved connections (open; edit, remove), the ones found, New connection…; This PC's: the volumes; SSH's: ~/.ssh/config's hosts (their files over SFTP; int a terminal there)",
		entryButtons: ["connections.edit", "connections.remove", "connections.internalTerminal"],
	},
	connectionSource: {
		title: "a source's connections", opens: "a source in the connections menu",
		items: [{ id: "newConnection", label: "New connection…", icon: "icon-file-new" }],
		entries: "the source's saved connections, then the ones it found",
	},
	terminal: {
		title: "a terminal's menu", opens: "right click on a terminal; Ctrl+Shift+F then X",
		items: [
			{ id: "copy", label: "copy", icon: "icon-copy", dimmed: ["noSelection"] },
			{ id: "paste", label: "paste", icon: "icon-paste" },
			"-",
			{ id: "clearScrollback", label: "clear scrollback", icon: "icon-trash" },
			{ id: "close", label: "close terminal", icon: "icon-close" },
		],
	},
	terminalPlaces: {
		title: "places for a terminal", opens: "places dropped on a terminal; under the terminal's menu from Ctrl+Shift+F then X (the other pane's chosen entries)",
		items: [
			{ id: "pasteName", label: "paste name only", icon: "icon-paste", dimmed: ["noPlaces"] },
			{ id: "pastePath", label: "paste full path", icon: "icon-paste", dimmed: ["noPlaces"] },
			{ id: "upload", label: "upload file", icon: "icon-arrow-up", dimmed: ["notRemote", "noPlaces"] },
		],
	},
} as const satisfies Record<string, MenuDef>;

export type MenuID = keyof typeof menus;

type ItemIDs<I> = I extends { readonly id: infer K; readonly children: readonly (infer C)[] } ? K | ItemIDs<C> : I extends { readonly id: infer K } ? K : never;

/** ItemID is a menu's items' IDs, its submenus' included. */
export type ItemID<M extends MenuID> = ItemIDs<(typeof menus)[M]["items"][number]> & string;

/** Does gives each of a menu's items what the code makes of it: its handler, whether it is dimmed…; undefined leaves the item out. */
export type Does<M extends MenuID, T> = { readonly [K in ItemID<M>]: T | undefined };

/** Shown is an item as the table gives it to a menu: its ID ("menu.item"), words, icon, letter. */
export interface Shown {
	id: string;
	label: string;
	icon?: string;
	emoji?: string;
	key?: string;
}

/**
 * menuItems builds a menu's items from its table: each item's ID, words and
 * icon from the table, the rest from does (what does gives wins); an item
 * does leaves undefined is left out, and so is a separator that would then
 * open or close the menu or follow another.
 */
export function menuItems<M extends MenuID, T extends object>(menu: M, does: Does<M, T>, separator: T): (T & Partial<Shown>)[] {
	const build = (items: readonly (MenuItemDef | "-")[]): (T & Partial<Shown>)[] => {
		const out: (T & Partial<Shown>)[] = [];
		let pendingSeparator = false;
		for (const item of items) {
			if (item === "-") {
				pendingSeparator = out.length > 0;
				continue;
			}
			const did = (does as Readonly<Record<string, T | undefined>>)[item.id];
			if (did === undefined) continue;
			if (pendingSeparator) out.push(separator);
			pendingSeparator = false;
			const shown: Shown & { children?: (T & Partial<Shown>)[] } = { id: `${menu}.${item.id}`, label: item.label };
			if ("icon" in item && item.icon) shown.icon = item.icon;
			if ("emoji" in item && item.emoji) shown.emoji = item.emoji;
			if ("key" in item && item.key) shown.key = item.key;
			if ("children" in item && item.children) shown.children = build(item.children);
			out.push({ ...shown, ...did });
		}
		return out;
	};
	return build(menus[menu].items);
}

/** letterMenuID is the ID of the menu a letter-menu chord (keytable.ts's letterMenus) opens: "Ctrl+B" "bookmarks". */
export function letterMenuID(chord: string): string {
	for (const [id, menu] of Object.entries(menus) as [string, MenuDef][]) if (menu.letters === chord) return id;
	return chord;
}

/** letterItemID is a letter menu's item's ID: its action's, or a submenu's own. */
export function letterItemID(chord: string, item: { action?: string; id?: string; key: string }): string {
	return `${letterMenuID(chord)}.${item.action ?? item.id ?? item.key}`;
}

/** rightAction is a menu row's button as the menus take it: its ID, icon, words, tooltip, colour. */
export function rightAction(id: ButtonID): { id: string; icon?: string; label?: string; title: string; color?: "green" } {
	const def: ButtonDef = buttons[id];
	const action: { id: string; icon?: string; label?: string; title: string; color?: "green" } = { id, title: def.title };
	if (def.icon) action.icon = def.icon;
	if (def.text) action.label = def.text;
	if (def.color) action.color = def.color;
	return action;
}

/** item is a menu's item as the table gives it: its ID ("menu.item"), words, icon. */
export function item<M extends MenuID>(menu: M, id: ItemID<M>): Shown {
	const find = (items: readonly (MenuItemDef | "-")[]): MenuItemDef | undefined => {
		for (const one of items) {
			if (one === "-") continue;
			if (one.id === id) return one;
			const inner = one.children && find(one.children);
			if (inner) return inner;
		}
		return undefined;
	};
	const found = find(menus[menu].items)!;
	const shown: Shown = { id: `${menu}.${found.id}`, label: found.label };
	if (found.icon) shown.icon = found.icon;
	if (found.emoji) shown.emoji = found.emoji;
	return shown;
}

/** FieldDef is a dialog's field the code makes. */
export interface FieldDef {
	readonly id: string;
	readonly kind: string;
	readonly about?: string;
}

/** DialogDef is a dialog the code makes (index.html holds the others): its title and fields; its buttons are buttons' "dialog:<id>"; uis, when given, the only UIs that have it (the web not among them: a dialog of the others the web declares, as keytable.ts's notInWeb a key). */
export interface DialogDef {
	readonly title: string;
	readonly fields: readonly FieldDef[];
	readonly uis?: readonly ("web" | "desktop" | "terminal")[];
}

/** dialogs are the dialogs the code makes, by ID, and those only the other UIs have. */
export const dialogs: Readonly<Record<string, DialogDef>> = {
	question: {
		title: "Question",
		fields: [{ id: "question.answer", kind: "text", about: "the answer; a password masked; absent for a yes or no question" }],
	},
	// F12's question (keytable.ts's notInWeb): the desktop and the
	// terminal quit; a page cannot close, so the web has neither
	quit: { title: "Quit commander?", fields: [], uis: ["desktop", "terminal"] },
};
