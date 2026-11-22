// The page's buttons and menus as data: the buttons the code makes (the
// ones index.html holds carry data-ui attributes instead), the toolbar's
// and the footer's order, the menus' items, the dialogs' lists' rows and
// the words the code says in the dialogs (prompts), the dialogs only the
// other UIs have, and the names of the conditions under which a button
// shows, is dimmed or lit. The code builds them from here (their icons, words and order) and
// gives each its handler; contract/generate reads this, keytable.ts and
// index.html into contract/contract.json, what the desktop and terminal UIs
// are held to. An ID is stable: the other UIs name their widgets by it. No
// DOM here.

import { defaultTextSize, terminalTextSizeKey, textSizeKey, textSizes } from "./features/textsize.ts";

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
	/** text is the words on the button; title its tooltip ("{name}" stands for what it is about); textWhen and
	 * titleWhen other words while a condition holds. */
	readonly text?: string;
	readonly title: string;
	readonly textWhen?: Readonly<Record<string, string>>;
	readonly titleWhen?: Readonly<Record<string, string>>;
	/** action is what it does: keytable.ts's Action or MenuAction where one is the same, else a name of its own. */
	readonly action?: string;
	/** shows is the condition the button shows under (always, when absent); dimmed the ones it is dimmed under; lit the one it is lit under. */
	readonly shows?: string;
	readonly dimmed?: readonly string[];
	readonly lit?: string;
	readonly color?: "green";
	/** within is the field (a form) a dialog's button the code makes sits in, under its rows. */
	readonly within?: string;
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
	shellBusy: "the pane shows a terminal whose shell is not waiting at its prompt with nothing typed on it (a program runs, a line is typed), or tells no prompt (a shell commander does not hook): Back, Forward and Up type a cd into it only then",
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
	hasLink: "the question carries a link to visit",
	hasMessage: "the dialog is given a message (a line above the field, the daemon's words)",
	notDelete: "the operation copies or moves (a delete has no Exclude filter)",
	localSession: "the daemon runs on the machine this UI shows on, so its desktop is the person's: the web's page and the daemon both on this machine's loopback; the desktop's and the terminal's daemon at a unix socket or a loopback address (the terminal's not over SSH)",
	ownText: "the UI draws its own text (the web and the desktop): its text sizes; a terminal UI's text is the terminal emulator's, which the terminal leaves out",
	desktopWindow: "the UI is a desktop window: a part only the desktop has (otherFields), which the web and the terminal leave out",
	hasExcludes: "the sync job excludes some files",
	notOne: "more than one entry, or none, is chosen",
	notOneFolder: "the entries chosen are not one folder",
	isFolder: "the entry is a folder",
	notArchive: "the entry is not an archive the unpack takes",
	noPacker: "no archive plugin writes any kind of archive (Connections.Sources' writes)",
	isLink: "one entry is chosen, a symbolic link",
	noOtherFolder: "the other pane shows no folder",
	moreThanTwo: "more than two entries are chosen",
	notOnDisk: "the folder is not on the daemon's disk",
	noOtherTabs: "the pane has no other tab",
	oneTab: "the pane has one tab",
	notBookmarked: "the tab shows a folder that is not bookmarked",
	noFolder: "the pane shows no folder",
	stashEmpty: "the stash holds no places",
	nothingChosen: "no entry is chosen",
	notWritable: "the pane shows no folder, or one that takes no changes",
	notTerminal: "the pane does not show a terminal",
	terminalHasNoKeys: "no terminal has the keyboard",
	noSelection: "the terminal has no selected text",
	noPlaces: "no places were dropped or chosen",
	notRemote: "the terminal is not on an SSH host",
	renaming: "Rename was pressed: the new name is asked for",
	fileConflict: "the conflict is a file's (or what is no folder on both sides): overwrite, rename, rename auto",
	folderConflict: "the conflict is a folder copied, moved or unpacked onto a folder of its name: merge, or a new numbered folder",
	viewerText: "the quick viewer shows a file's text or bytes (not Markdown, a picture or a PDF)",
	viewerBusy: "the quick viewer searches, or counts lines to go to one",
	noSearch: "nothing was searched for in the quick viewer yet",
	viewerWrap: "the quick viewer wraps long lines (else it cuts them, scrolled sideways)",
	viewerHex: "the quick viewer shows the bytes in hex",
	viewerNumbers: "the quick viewer shows line numbers",
	viewerNoLanguage: "the quick viewer has no language to colour its text by (none found from the file's name and first bytes, none chosen), or shows hex",
	viewerColoured: "the quick viewer colours its text by its language (commanderd's lexers)",
	viewerNoLayout: "the quick viewer's language has no layout for reading (JSON and XML have one), or it shows hex",
	viewerFormatted: "the quick viewer shows the file laid out for reading (a virtual view: the file is not changed)",
	alwaysHidden: "never shown (kept for the old UI's markup)",
	deleteForGood: "a delete in the pane is for good: Settings' Delete says Delete for good, or the pane shows an archive or a connection (else it moves to the trash)",
	trashNotListed: "the daemon's system does not let its trash be listed nor emptied (macOS: Finder's Trash); the note says so",
	trashEmptyOrNotListed: "the trash holds nothing, or is not listed (macOS)",
};

/** buttons are the buttons the code makes, by ID. */
export const buttons = {
	// the tabs
	"tab.close": { where: "tab", icon: "icon-close", title: "Close tab", action: "closeTab", shows: "notPinned" },
	"tab.pinned": { where: "tab", kind: "mark", emoji: "📌", title: "Pinned", shows: "pinned" },

	// the stash
	"stash.chip": { where: "stash", kind: "mark", icon: "icon-file", iconWhen: { folder: "icon-folder" }, title: "{place}" },
	"stash.remove": { where: "stash", text: "×", title: "Remove from stash", action: "unstash" },

	// the quick viewer's status line
	"quickViewer.stop": { where: "quickViewer", text: "Stop", title: "Stop the search", action: "stopViewer", shows: "viewerBusy" },

	// a pane's toolbar (its order: toolbar)
	"toolbar.disks": { where: "toolbar", icon: "icon-disks", title: "List all disks", action: "disks", shows: "windows" },
	"toolbar.home": { where: "toolbar", icon: "icon-home", title: "Home", action: "home" },
	"toolbar.properties": { where: "toolbar", icon: "icon-info", title: "Properties", action: "properties" },
	"toolbar.mkdir": { where: "toolbar", icon: "icon-folder-new", title: "Create folder", action: "mkdir", dimmed: ["readOnly"] },
	"toolbar.newFile": { where: "toolbar", icon: "icon-file-new", title: "Create file", action: "newFile", dimmed: ["readOnly"] },
	"toolbar.delete": { where: "toolbar", icon: "icon-trash", title: "Move to the trash", titleWhen: { deleteForGood: "Delete for good" }, action: "delete", dimmed: ["readOnly"] },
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
	"footer.F8": {
		where: "footer", text: "F8 Trash", title: "F8 — Trash", textWhen: { deleteForGood: "F8 Delete" }, titleWhen: { deleteForGood: "F8 — Delete" }, action: "delete",
	},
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
	// the old page's "ext" (the owner, 2026-11-13): the desktop's terminal running ssh there, detached (Desktop.Launch "ssh")
	"connections.externalTerminal": { where: "menu:connections", icon: "icon-play", text: "ext", color: "green", title: "Open in external terminal (detached)", action: "sshExternal", shows: "localSession" },

	// the dialogs' buttons the code makes
	"trash.restore": { where: "dialog:trash", icon: "icon-arrow-left", title: "Restore", action: "restoreTrash" },
	"trash.remove": { where: "dialog:trash", icon: "icon-trash", title: "Remove for good", action: "removeTrash" },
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
	"settings.removeGroup": { where: "dialog:settings", icon: "icon-trash", title: "Remove {group}", action: "removeGroup" },
	"connectionEditor.deleteEntry": { where: "dialog:connectionEditor", within: "connectionEditor.form", text: "Delete entry", title: "Delete entry", action: "deleteEntry" },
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
export const footer: readonly { readonly id: FooterID; readonly key: string; readonly label: string; readonly labelWhen?: Readonly<Record<string, string>> }[] = [
	{ id: "footer.F1", key: "F1", label: "Props" },
	{ id: "footer.F2", key: "F2", label: "Rename" },
	{ id: "footer.F3", key: "F3", label: "View" },
	{ id: "footer.F4", key: "F4", label: "Edit" },
	{ id: "footer.F5", key: "F5", label: "Copy" },
	{ id: "footer.F6", key: "F6", label: "Move" },
	{ id: "footer.F7", key: "F7", label: "MkDir" },
	{ id: "footer.F8", key: "F8", label: "Trash", labelWhen: { deleteForGood: "Delete" } },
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
	/** lit is the condition the item shows checked (✓) under: a setting it toggles. */
	readonly lit?: string;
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
			{ id: "unpack", label: "unpack", icon: "icon-unpack", dimmed: ["notArchive"] },
			{ id: "pack", label: "pack", icon: "icon-pack", dimmed: ["readOnly", "noPacker"], submenu: "pack" },
			"-",
			{ id: "copyPath", label: "copy path", icon: "icon-copy" },
			{ id: "copyTargetPath", label: "copy target path", icon: "icon-target", shows: "isLink" },
			{ id: "bookmark", label: "bookmark", icon: "icon-bookmarks", dimmed: ["notOneFolder"] },
			{ id: "stash", label: "stash", icon: "icon-stash" },
			{ id: "note", label: "note", icon: "icon-form-edit" },
			{ id: "sync", label: "sync", icon: "icon-sync", dimmed: ["notOneFolder", "noOtherFolder"] },
			"-",
			{ id: "delete", label: "move to the trash", labelWhen: { deleteForGood: "delete for good" }, icon: "icon-trash", dimmed: ["readOnly"] },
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
	pack: {
		title: "pack", opens: "the entry menu's pack; Ctrl+Shift+F then P",
		items: [], entries: "the kinds of archive the archive plugins write (each source's writes, in the sources' order, a kind once): \"<label> (<extension>)\"; one asks the archive's name (input.pack) and packs the chosen entries into it, beside them",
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
		items: [{ id: "clear", label: "clear the stash", icon: "icon-trash", dimmed: ["stashEmpty"] }, "-"], entries: "the stashed places; one is shown in the pane (its folder, the cursor on it)", entryButtons: ["stash.list.remove"],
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
		entries: "the sources plugins bring (SFTP, FTP, S3…), each a submenu: its saved connections (open; edit, remove), the ones found, New connection…; This PC's: the volumes; SSH's: ~/.ssh/config's hosts, each a terminal tab running ssh there (a click, or int), or the desktop's terminal running ssh there, detached (ext, in a local session); their files are the SFTP source's (the hosts found there)",
		entryButtons: ["connections.edit", "connections.remove", "connections.internalTerminal", "connections.externalTerminal"],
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
	viewer: {
		title: "the quick viewer's menu", opens: "the quick viewer's ☰",
		items: [
			{ id: "search", label: "search…" },
			{ id: "searchBackward", label: "search backward…" },
			{ id: "next", label: "next match", dimmed: ["noSearch"] },
			{ id: "previous", label: "previous match", dimmed: ["noSearch"] },
			"-",
			{ id: "wrap", label: "wrap", lit: "viewerWrap" },
			{ id: "hex", label: "hex", lit: "viewerHex" },
			{ id: "numbers", label: "line numbers", lit: "viewerNumbers" },
			{ id: "language", label: "language", dimmed: ["viewerHex"], submenu: "viewerLanguage" },
			"-",
			{ id: "line", label: "go to line…" },
			{ id: "offset", label: "go to offset…" },
			{ id: "percent", label: "go to percent…" },
		],
	},
	viewerLanguage: {
		title: "the quick viewer's language", opens: "the quick viewer menu's language",
		items: [], entries: "\"plain\" then the languages commanderd colours (Files.View's languages), the one the viewer colours by checked; one colours the text by it (plain: none) and turns the colours on, a layout for reading off",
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

// --- the file list: its rows' icons and names, its header's sort mark ---------

/** RowIconDef is the icon (a sprite icon's ID) the file list's rows of a kind show in its icon column: kind "folder" (an entry that opens as a folder: entries.ts's isFolder) or "file" (any other). */
export interface RowIconDef {
	readonly kind: "folder" | "file";
	readonly icon: string;
	readonly about: string;
}

/** fileList is the file list's rows and header as pane.ts paints them (the columns are /columns.json's, shared.ts's DefaultColumns until it is read): each row's icon by its kind, its name's words ("{name}" stands for what the code fills in), a link's target after its name behind the target's icon, the sorted column's mark after its title. */
export const fileList = {
	rowIcons: [
		{ kind: "folder", icon: "icon-folder", about: "a folder, a link to a folder, the \"..\" row" },
		{ kind: "file", icon: "icon-file", about: "any other entry: a file, a link to a file, a special file" },
	] as readonly RowIconDef[],
	name: { text: "{name}", about: "the entry's name as it is, with no mark before it (a folder's mark is its icon); the \"..\" row's \"..\"" },
	found: { text: "{path}", about: "a search's result: its path from the folder searched" },
	link: { text: "{name}  {icon}{target}", icon: "icon-target", about: "a link that has a target: its name, two spaces, the icon, the target dimmed and smaller" },
	sortMark: { ascending: " ▲", descending: " ▼" },
	computing: { icon: "icon-gauge", title: "Computing size…", about: "a folder's size column while its size is counted (Space, the size of the chosen folders): the icon, its words its tooltip and accessible name; it pulses where motion is not reduced" },
} as const;

/** rowIcon is the icon of a row: a folder's, or a file's. */
export function rowIcon(folder: boolean): string {
	const kind = folder ? "folder" : "file";
	return fileList.rowIcons.find((one) => one.kind === kind)!.icon;
}

// --- the dialogs' layout: what index.html's markup cannot say ----------------

/** RowPart is a part of a list's row, left to right (a card's: its labelled lines top to bottom, then its buttons): an icon, words ("{name}" stands for what the code fills in), a labelled line, a field, or one place of buttons (the first whose shows holds; none, an empty place). */
export type RowPart =
	| { readonly icon: string }
	| { readonly text: string; readonly about?: string }
	| { readonly label: string; readonly text: string; readonly shows?: string }
	| { readonly field: string; readonly placeholder?: string }
	| { readonly buttons: readonly ButtonID[] };

/** ListDef is a dialog's list (a field of kind list): its rows' parts, and its words with no row and while it loads. */
export interface ListDef {
	readonly row: readonly RowPart[];
	readonly empty?: string;
	readonly loading?: string;
	/** groups are the list's headings, each over the rows of one kind (the rows' own, as the daemon gives it), in order; others the heading of
	 * any other kind; sorted how the rows go within a heading. */
	readonly groups?: readonly { readonly kind: string; readonly title: string }[];
	readonly others?: string;
	readonly sorted?: string;
}

/** lists are the dialogs' lists, by their field's ID; the Ops Q's and Sync Jobs' code lays its rows' buttons (and the cards' lines) out from here. */
export const lists = {
	"trash.items": {
		row: [
			{ icon: "the item's kind: a folder's or a file's" },
			{ text: "{name}" },
			{ text: "{location}", about: "where it was, where Restore puts it back" },
			{ text: "{deleted}", about: "when it was moved in, as the lists write a time; empty where the trash does not say" },
			{ text: "{size}", about: "a file's size; none for a folder" },
			{ buttons: ["trash.restore"] },
			{ buttons: ["trash.remove"] },
		],
		empty: "The trash is empty",
		loading: "Reading the trash…",
	},
	"opsQueue.jobs": {
		row: [
			{ icon: "the job's kind" },
			{ text: "{what} → {where}", about: "a delete for good: {what} and a skull (to the trash: no skull); a sync job's: (sync: {name}) after" },
			{ text: "{PHASE}", about: "and (n msgs) when the job has failures" },
			{ buttons: ["opsQueue.pause", "opsQueue.resume"] },
			{ buttons: ["opsQueue.details", "opsQueue.run"] },
			{ buttons: ["opsQueue.remove", "opsQueue.cancel"] },
			{ text: "{KIND}", about: "the job's kind; a delete to the trash: TRASH" },
		],
		empty: "empty",
	},
	"syncJobs.jobs": {
		row: [
			{ label: "Name", text: "{name}" },
			{ label: "Source", text: "{source}" },
			{ label: "Destination", text: "{destination}" },
			{ label: "Interval", text: "{interval}" },
			{ label: "Excludes", text: "{excludes}", shows: "hasExcludes" },
			{ label: "Last run", text: "{lastRun}" },
			{ label: "Next run", text: "{nextRun}" },
			{ label: "Status", text: "{status}" },
			{ buttons: ["syncJobs.pause", "syncJobs.resume", "syncJobs.runNow"] },
			{ buttons: ["syncJobs.edit"] },
			{ buttons: ["syncJobs.remove"] },
			{ buttons: ["syncJobs.enabled"] },
		],
		empty: "none",
	},
	"settings.customGroups": {
		row: [{ text: "{Group}" }, { field: "text", placeholder: "ext1,ext2,…" }, { buttons: ["settings.removeGroup"] }],
	},
	"settings.plugins": {
		row: [{ icon: "the source's" }, { text: "{KIND} · {title}" }, { text: "{extensions}" }, { text: "{name}", about: "and (read-only) for a read-only source" }],
		empty: "(no sources)",
		loading: "Loading…",
		groups: [
			{ kind: "disk", title: "Disk" },
			{ kind: "archive", title: "Archives and images" },
			{ kind: "remote", title: "Network and cloud" },
		],
		others: "{Kind}: any other kind under its own heading, the kind capitalised, after these, by kind",
		sorted: "by title, without case, then by name",
	},
	"connectionEditor.entries": {
		row: [{ text: "{name}", about: "its name, else its location's, else (unnamed); a • when changed" }],
	},
} as const satisfies Record<string, ListDef>;

/** ListID is a list's field ID. */
export type ListID = keyof typeof lists;

/** rowButtons are a list's row's places of buttons, in order: each the IDs that take the place. */
export function rowButtons(list: ListID): (readonly ButtonID[])[] {
	const row: readonly RowPart[] = lists[list].row;
	return row.flatMap((part) => ("buttons" in part ? [part.buttons] : []));
}

/** cardLines are a list's card's labelled lines, in order. */
export function cardLines(list: ListID): { label: string; text: string; shows?: string }[] {
	const row: readonly RowPart[] = lists[list].row;
	return row.flatMap((part) => ("label" in part ? [{ ...part }] : []));
}

/** PromptDef is what the code says in a dialog of index.html's: its title, its text, its field's first value, and its buttons' words where they are not the buttons' own ("{name}" stands for what the code fills in); asks is what shows it. */
export interface PromptDef {
	readonly title?: string;
	readonly text?: string;
	readonly initial?: string;
	readonly buttons?: Readonly<Record<string, string>>;
	/** default is the button Enter presses and the keys start on where it is not the bar's primary: a question that loses data defaults to the answer that loses none, a delete's or a removal's Cancel, a file conflict's Skip (the owner, 2026-11-20, goframework R211); the primary keeps its look and place. */
	readonly default?: string;
	readonly asks: string;
}

/** prompts are the words the code puts in the dialogs, by "<dialog>.<name>"; the code says them from here (fill). */
export const prompts = {
	"confirm.trash": {
		text: "Move {what} to the trash?", buttons: { "confirm.ok": "Move to the trash" }, default: "confirm.cancel",
		asks: "the entry menu's delete on the daemon's disk with the setting Move to the trash, the default ({what}: \"name\" or \"n items\")",
	},
	"confirm.deleteForGood": {
		text: "Delete {what} for good?", buttons: { "confirm.ok": "Delete for good" }, default: "confirm.cancel",
		asks: "the entry menu's delete with the setting Delete for good, and always in an archive or on a connection ({what}: \"name\" or \"n items\")",
	},
	"confirm.removeSync": { text: "remove sync pairing \"{name}\"?", default: "confirm.cancel", asks: "a sync job's Remove" },
	"confirm.removeConnection": { text: "remove the connection \"{name}\"?\nIts tabs go home; its bookmarks and sync jobs go.", default: "confirm.cancel", asks: "a saved connection's remove, in the connections menu" },
	"input.newFolder": { title: "New folder name", asks: "F7; Create folder" },
	"input.newFile": { title: "New file name", asks: "Create file" },
	"confirm.renameTaken": { title: "\"{name}\" is taken", text: "Rename to the next free numbered name instead ({example})?", asks: "a rename (F2) onto a name taken: OK renames automatically (RenameRequest.auto)" },
	"input.rename": { title: "Rename \"{name}\"", initial: "{name}", asks: "F2 (the name's base selected)" },
	"input.pack": { title: "Pack into {label}", initial: "{name}", asks: "a kind in the pack menu: the archive's name, beside the entries (the entry's name, or the folder's for several, and the kind's extension)" },
	"input.symlink": { title: "Symbolic link to \"{name}\"", initial: "{name}.link", asks: "Symbolic Link, for each entry" },
	"input.tabTitle": { title: "Tab title (empty: the folder's name)", initial: "{title}", asks: "a tab's rename" },
	"input.cdInto": { title: "CD into folder", initial: "{path}", asks: "the path's CD into…; Ctrl+G then C" },
	"input.addProgram": {
		title: "Add {kind} (a command line)",
		text: "The program and its arguments, as a shell reads them; {hint} {stands} for {what}.\ne.g. {example}",
		asks: "Settings' add beside a program ({kind}: viewer, editor, terminal, compare)",
	},
	"input.goToLine": { title: "Go to line", text: "Line, the first is 1", asks: "the quick viewer's go to line…" },
	"input.goToOffset": { title: "Go to offset", text: "Offset in bytes: 4096, 0x1000", asks: "the quick viewer's go to offset…" },
	"input.goToPercent": { title: "Go to percent", text: "Share of the file: 50", asks: "the quick viewer's go to percent…" },
	"input.addGroup": { title: "Custom group name (lowercase, no spaces — e.g. fonts, research)", asks: "Settings' Add custom group" },
	"info.failed": { text: "{what}: {error}", asks: "a call that failed" },
	"info.moveReadOnly": { text: "The folder is read-only: its entries can be copied, not moved.", asks: "F6 in a folder that takes no changes" },
	"info.compareChoose": { text: "Compare: put the cursor on (or select) one entry in each pane, or select two in one pane", asks: "Compare without two entries" },
	"info.compareKinds": { text: "Compare: both sides must be the same kind — one is a folder, the other a file", asks: "Compare of a folder and a file" },
	"info.downloadNoFolder": { text: "Download: the active pane shows no folder", asks: "Download URL with no folder shown" },
	"info.downloadReadOnly": { text: "Download: the active pane's folder takes no changes", asks: "Download URL in a folder that takes no changes" },
	"info.syncNeedsFolders": { text: "Open a folder in each pane: the active pane's is the source, the other's the destination.", asks: "Sync Jobs' New… without a folder in each pane" },
	"info.badGroupName": { text: "Invalid group name: use lowercase letters/digits/underscore/dash, and don't reuse a built-in name", asks: "Add custom group with a name it cannot take" },
	"info.groupExists": { text: "That group already exists", asks: "Add custom group with a name it has" },
	"opConfirm.transfer": { text: "{Verb} {what} to {destination}?", buttons: { "opConfirm.ok": "{Verb}", "opConfirm.queue": "{Verb} Q" }, asks: "F5, F6, paste ({Verb}: Copy or Move)" },
	"opConfirm.trash": {
		text: "Move {what} to the trash?", buttons: { "opConfirm.ok": "Move to the trash", "opConfirm.queue": "Move to the trash Q" }, default: "opConfirm.cancel",
		asks: "F8, Delete on the daemon's disk with the setting Move to the trash, the default (no Exclude filter)",
	},
	"opConfirm.deleteForGood": {
		text: "Delete {what} for good?", buttons: { "opConfirm.ok": "Delete for good", "opConfirm.queue": "Delete for good Q" }, default: "opConfirm.cancel",
		asks: "F8, Delete with the setting Delete for good, and always in an archive or on a connection (no Exclude filter)",
	},
	"drop.entries": { text: "{what} → {folder}", asks: "entries dragged onto a pane's list" },
	"opProgress.job": { title: "{Verbing}…", asks: "a job started now (Copying, Moving, Deleting, Moving to the trash, Syncing, Unpacking, Packing, Downloading; else Working)" },
	"info.trashFailed": { text: "{what}: {error}", asks: "a trash call that failed (restore, remove, empty, list)" },
	"confirm.emptyTrash": {
		text: "Empty the trash? Everything in it is deleted for good, what other programs put there too.", buttons: { "confirm.ok": "Empty the trash" }, default: "confirm.cancel",
		asks: "the trash's Empty the trash",
	},
	"confirm.removeTrash": {
		text: "Remove {name} from the trash for good?", buttons: { "confirm.ok": "Remove for good" }, default: "confirm.cancel",
		asks: "a trash item's Remove for good",
	},
	"overwrite.conflict": {
		title: "Overwrite?",
		text: "\"{name}\" already exists.\n\n{Existing and Incoming: Size, Created, Modified}",
		initial: "{name}",
		// a file's conflict: Skip, not Overwrite (R211; Overwrite keeps its look and place); a folder's keeps Merge, which loses nothing
		default: "overwrite.skip",
		asks: "a copy or move whose target holds the name (the daemon's own title, when not \"The target holds this already\", in place of Overwrite?; its message after the table)",
	},
	"question.text": { title: "Input", text: "{message}", asks: "the daemon asks for a line (its own title, when it gives one, in place of the prompt's)" },
	"question.secret": { title: "Password", text: "{message}", asks: "the daemon asks for a password (masked)" },
	"question.confirm": { title: "Confirm", text: "{message}", buttons: { "question.ok": "Yes", "question.cancel": "No" }, asks: "the daemon asks yes or no (no field)" },
	"question.confirmCancelFirst": {
		title: "Confirm",
		text: "{message}",
		buttons: { "question.ok": "Yes", "question.cancel": "No" },
		default: "question.cancel",
		asks: "the daemon asks yes or no where yes loses something (no field; Question.cancelFirst: an SSH host's known key replaced): No the default (R211)",
	},
	"viewerSearch.forward": { title: "Search", asks: "the quick viewer's search…" },
	"viewerSearch.backward": { title: "Search backward", asks: "the quick viewer's search backward…" },
	"upload.files": { text: "Transferring {count} {files}…", asks: "places dropped on an SSH host's terminal ({files}: file or files)" },
} as const satisfies Record<string, PromptDef>;

/** PromptID is a prompt's ID: "<dialog>.<name>". */
export type PromptID = keyof typeof prompts;

/** fill puts values in a template's "{name}"s; a name values lacks stays as it is. */
export function fill(template: string, values: Readonly<Record<string, string | number>> = {}): string {
	return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** said is a prompt's words, filled. */
export interface Said {
	title: string;
	text: string;
	initial: string;
	buttons: Record<string, string>;
	/** default is the button the keys start on and Enter presses where it is not the primary ("" for the primary). */
	default: string;
}

/** say is a prompt's words with values filled in (an absent part is ""). */
export function say(id: PromptID, values: Readonly<Record<string, string | number>> = {}): Said {
	const def: PromptDef = prompts[id];
	const buttons: Record<string, string> = {};
	for (const [button, words] of Object.entries(def.buttons ?? {})) buttons[button] = fill(words, values);
	return { title: fill(def.title ?? "", values), text: fill(def.text ?? "", values), initial: fill(def.initial ?? "", values), buttons, default: def.default ?? "" };
}

/** LayoutItem is a part of a dialog's body, top to bottom: words, a labelled value, a field (with the buttons beside it), a list, a button, or a section with a heading. */
export type LayoutItem =
	| { readonly text: string; readonly shows?: string }
	| { readonly label: string; readonly text: string; readonly shows?: string }
	| { readonly field: string; readonly kind: string; readonly label?: string; readonly placeholder?: string; readonly buttons?: readonly string[]; readonly hint?: string; readonly shows?: string; readonly dimmed?: readonly string[] }
	| { readonly list: string; readonly row: readonly RowPart[]; readonly empty?: string; readonly loading?: string; readonly buttons?: readonly string[] }
	| { readonly button: string; readonly label: string; readonly icon?: string; readonly shows?: string }
	| { readonly section: string; readonly items: readonly LayoutItem[]; readonly shows?: string };

/** BarItem is a part of a dialog's button bar, left to right: a button (its words, else its tooltip; its icon), or words (and the link in them); side is the group it sits in; primary the default button (Enter), cancel the paired dismiss beside it. */
export interface BarItem {
	readonly button?: string;
	readonly text?: string;
	readonly link?: string;
	readonly label?: string;
	readonly icon?: string;
	readonly side: "left" | "right";
	readonly primary?: true;
	readonly cancel?: true;
	readonly dimmed?: readonly string[];
}

/** FieldDef is a dialog's field the code makes. */
export interface FieldDef {
	readonly id: string;
	readonly kind: string;
	readonly about?: string;
}

/** DialogDef is a dialog only the other UIs have (index.html holds the web's): its title, fields and layout; its buttons are buttons' "dialog:<id>"; uis the only UIs that have it (the web not among them: a dialog of the others the web declares, as keytable.ts's notInWeb a key). */
export interface DialogDef {
	readonly title: string;
	readonly fields: readonly FieldDef[];
	readonly uis?: readonly ("web" | "desktop" | "terminal")[];
	readonly layout?: { readonly items: readonly LayoutItem[]; readonly footer: readonly BarItem[] };
}

/** OtherFieldDef is a field only another UI has in a dialog the page holds: the dialog, the field it follows there (after), its row as the layout says it (kind, label, hint: the words after it), uis the only UIs that have it (the web not among them), shows the condition a UI without it reads the layout by (desktopWindow), about what it keeps, setting the workspace setting it keeps, its values and default. */
export interface OtherFieldDef {
	readonly dialog: string;
	readonly after: string;
	readonly kind: string;
	readonly label: string;
	readonly hint?: string;
	readonly uis: readonly ("desktop" | "terminal")[];
	readonly shows: string;
	readonly about: string;
	readonly setting: { readonly key: string; readonly values: readonly string[]; readonly default: string };
}

/** otherFields are the fields only the other UIs have in the page's dialogs, by ID: a window's own settings, declared here as keytable.ts's notInWeb declares a key and dialogs a dialog. */
export const otherFields: Readonly<Record<string, OtherFieldDef>> = {
	// the desktop window's title bar and frame: the desktop's (System,
	// the default) or goframework's own, drawn by desktop-ui in the look
	// (Custom); a window takes it when it is made
	"settings.titleBar": {
		dialog: "settings", after: "settings.theme", kind: "select", label: "Title bar", hint: "the desktop's frame, or goframework's own",
		uis: ["desktop"], shows: "desktopWindow",
		about: "the desktop window's title bar and frame: the desktop's (system) or goframework's own, in the look (custom)",
		setting: { key: "desktop.titleBar", values: ["system", "custom"], default: "system" },
	},
};

/** FieldSetting is the workspace setting a field keeps: its key ("{renderer}" the UI's kind of renderer: web, desktop), its values, its default. */
export interface FieldSetting {
	readonly key: string;
	readonly values: readonly string[];
	readonly default: string;
}

/** fieldSettings are the settings the page's own fields keep per kind of renderer, by the field's ID (features/textsize.ts). */
export const fieldSettings: Readonly<Record<string, FieldSetting>> = {
	"settings.textSize": { key: textSizeKey("{renderer}"), values: textSizes.map(String), default: String(defaultTextSize) },
	"settings.terminalTextSize": { key: terminalTextSizeKey("{renderer}"), values: textSizes.map(String), default: String(defaultTextSize) },
};

/** dialogs are the dialogs only the other UIs have, by ID. */
export const dialogs: Readonly<Record<string, DialogDef>> = {
	// F12's question (keytable.ts's notInWeb): the desktop and the
	// terminal quit; a page cannot close, so the web has neither. Laid out
	// as the web's confirm dialog: Cancel and the primary on the right.
	quit: {
		title: "Quit commander?", fields: [], uis: ["desktop", "terminal"],
		layout: { items: [], footer: [{ label: "Cancel", side: "right", cancel: true }, { label: "Quit", side: "right", primary: true }] },
	},
};
