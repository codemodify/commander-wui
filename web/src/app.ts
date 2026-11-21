// The page's shared context: the connection and the daemon's APIs, the
// workspace mirror, what this page's person looks at in each tab (never the
// daemon's), and the jobs' progress as the daemon publishes it. Every part
// of the page gets the App and keeps nothing global of its own.

import type { Connection } from "app-client-typescript";
import type {
	Connections, Daemon, Desktop, Files, JobProgress, Jobs, Place, Terminals,
} from "./commanderapi.ts";
import type { Workspace } from "./workspace.ts";

export interface APIs {
	files: Files;
	jobs: Jobs;
	terminals: Terminals;
	connections: Connections;
	desktop: Desktop;
	daemon: Daemon;
}

/** View is what this page shows of a tab: the daemon never knows it. */
export interface View {
	/** cursor is the entry's name the cursor is on. */
	cursor: string | null;
	/** selection holds the selected entries' names; anchor is where a Shift+click range starts. */
	selection: Set<string>;
	anchor: string | null;
	scrollTop: number;
	/** filter narrows the listing by name, as typed; filterShown tells whether its row is open. */
	filter: string;
	filterShown: boolean;
	/** search is the pane's search row: its pattern, case, whether open. */
	search: string;
	searchCaseSensitive: boolean;
	searchShown: boolean;
}

/** Views holds each tab's View, made on first use, dropped with its tab. */
export class Views {
	private views = new Map<string, View>();

	get(tab: string): View {
		let view = this.views.get(tab);
		if (!view) {
			view = {
				cursor: null, selection: new Set(), anchor: null, scrollTop: 0, filter: "", filterShown: false,
				search: "", searchCaseSensitive: false, searchShown: false,
			};
			this.views.set(tab, view);
		}
		return view;
	}

	/** keep drops the views of tabs that are gone. */
	keep(tabs: Iterable<string>): void {
		const kept = new Set(tabs);
		for (const id of this.views.keys()) if (!kept.has(id)) this.views.delete(id);
	}
}

/** Progress is the jobs' progress, as the daemon last published it. */
export class Progress {
	private jobs = new Map<string, JobProgress>();
	private listeners = new Set<() => void>();

	/** update takes a ProgressEvent's payload. */
	update(progress: JobProgress[] | null): void {
		for (const job of progress ?? []) this.jobs.set(job.id, job);
		for (const listener of this.listeners) listener();
	}

	of(job: string): JobProgress | undefined {
		return this.jobs.get(job);
	}

	forget(job: string): void {
		this.jobs.delete(job);
	}

	listen(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

/** Hooks are what one part of the page asks of another, set by the part that does it. */
export interface Hooks {
	/** viewerKey gives a key typed while a quick viewer has the focus to it (target inside it): true when it took it. */
	viewerKey?: (event: KeyboardEvent, chord: string, target: HTMLElement) => boolean;
	/** focusViewer gives the quick viewer over pane the keyboard, telling whether one shows there. */
	focusViewer?: (pane: string) => boolean;
	/** openViewer shows a file in the quick viewer, in the pane opposite to pane. */
	openViewer?: (pane: string, place: Place) => void;
	/** closeViewer closes a pane's quick viewer (Esc), and tells whether one was open. */
	closeViewer?: (pane: string) => boolean;
	/** showJob shows a job's progress dialog (after starting one in the foreground). */
	showJob?: (job: string) => void;
	/** newPairing opens the pairing editor for a new pairing of source into target ("sync to other pane…"). */
	newPairing?: (source: Place, target: Place) => void;
	/** cursorMoved tells that a pane's cursor went to an entry (null: the ".." row or nothing), so that an open quick
	 * viewer follows it; the panes call it. */
	cursorMoved?: (pane: string, place: Place | null) => void;
	/** focusPane gives a pane the keyboard. */
	focusPane?: (pane: string) => void;
	/** dropOnTerminal handles places dropped on a terminal tab's terminal. */
	dropOnTerminal?: (terminal: string, places: Place[]) => void;
	/** showTerminal shows a terminal tab's terminal in a pane's terminal host (the panes call it when such a tab becomes
	 * the one a pane shows); hideTerminal when the pane shows another tab. */
	showTerminal?: (pane: string, tab: string, host: HTMLElement) => void;
	hideTerminal?: (pane: string) => void;
	/** focusTerminal gives a pane's terminal the keyboard. */
	focusTerminal?: (pane: string) => void;
	/** terminalMenu shows the menu of the terminal a pane shows at (x, y): copy, paste, clear the scrollback, close, and
	 * places (the other pane's) to paste or upload; it tells whether the pane shows one. */
	terminalMenu?: (pane: string, x: number, y: number, places: Place[]) => boolean;
	/** openTerminal opens a terminal tab in a pane: on the daemon's machine in folder, or on an SSH host. */
	openTerminal?: (pane: string, folder: Place | null, host?: string) => void;
	/** refreshPane lists a pane's folder again. */
	refreshPane?: (pane: string) => void;
	/** repaintPanes paints the panes' lists again, measured anew (the interface's text size changed). */
	repaintPanes?: () => void;
	/** sources are the source plugins' descriptions (Connections.Sources), loaded once, for archives' extensions,
	 * read-only sources and the connections manager. */
	sources?: () => Promise<import("./commanderapi.ts").SourceDescription[]>;
	/** showJobs opens the jobs' queue (F9). */
	showJobs?: () => void;
	/** showPairings opens the pairings (F10). */
	showPairings?: () => void;
	/** showConnections opens the connections manager, for a pane. */
	showConnections?: (pane: string, anchor: HTMLElement) => void;
	/** showSettings opens the settings. */
	showSettings?: () => void;
	/** showTrash opens the trash (features/trash.ts). */
	showTrash?: () => void;
	/** showHelp opens the help. */
	showHelp?: () => void;
}

export interface App {
	connection: Connection;
	api: APIs;
	workspace: Workspace;
	views: Views;
	progress: Progress;
	hooks: Hooks;
	/** keysCaptured tells whether the page takes the browser's shortcuts (the header's toggle). */
	keysCaptured: () => boolean;
}

/** The panes, left first. */
export const panes = ["left", "right"] as const;
export type PaneID = (typeof panes)[number];

/** other is the pane opposite to pane. */
export function other(pane: string): PaneID {
	return pane === "left" ? "right" : "left";
}
