// The workspace as the daemon shares it: a mirror kept by Workspace.Attach
// (a snapshot, then every change, versioned), which the page's parts read
// and listen to. Changing it is always a command to the daemon
// (Workspace.Apply); the mirror changes when the daemon says so.

import type {
	Bookmark, Change, Command, Connection, Job, Pairing, Pane as PaneValue, Place, Question, Snapshot, Tab,
	Workspace as WorkspaceAPI,
} from "./commanderapi.ts";
import { applyTheme } from "./features/themes.ts";

/** Pane is a pane as the mirror holds it: its tabs never null. */
export type Pane = Omit<PaneValue, "tabs"> & { tabs: string[] };

/** State is the workspace as the mirror holds it: a Snapshot whose collections are never null. */
export type State = Omit<Snapshot, "panes" | "tabs" | "bookmarks" | "stash" | "themes" | "settings" | "connections" | "pairings" | "jobs" | "questions"> & {
	panes: Pane[];
	tabs: Tab[];
	bookmarks: Bookmark[];
	stash: Place[];
	themes: Record<string, string>;
	settings: Record<string, string>;
	connections: Connection[];
	pairings: Pairing[];
	jobs: Job[];
	questions: Question[];
};

/** What changed, so a listener redraws only what it shows. */
export interface Changed {
	/** whole: a snapshot replaced everything. */
	whole: boolean;
	tabs: Set<string>;
	panes: Set<string>;
	activePane: boolean;
	clipboard: boolean;
	bookmarks: boolean;
	stash: boolean;
	notes: boolean;
	/** themes: the kinds of renderer whose theme changed. */
	themes: Set<string>;
	settings: boolean;
	connections: boolean;
	pairings: boolean;
	jobs: boolean;
	questions: boolean;
}

export type Listener = (changed: Changed) => void;

function nothing(whole: boolean): Changed {
	return {
		whole, tabs: new Set(), panes: new Set(), activePane: false, clipboard: false, bookmarks: false, stash: false,
		notes: false, themes: new Set(), settings: false, connections: false, pairings: false, jobs: false, questions: false,
	};
}

/** Workspace mirrors the daemon's workspace. */
export class Workspace {
	state: State | null = null;
	private listeners = new Set<Listener>();
	private attachment: AbortController | null = null;

	private api: WorkspaceAPI;

	// a plain field, not a parameter property: node's type stripping runs the tests
	constructor(api: WorkspaceAPI) {
		this.api = api;
	}

	/** listen calls listener after every change; the returned function stops it. */
	listen(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** attach follows the workspace over the connection made now, from the version held (a reconnect gets what it missed). */
	attach(): void {
		this.attachment?.abort();
		const attachment = new AbortController();
		this.attachment = attachment;
		void (async () => {
			try {
				const updates = await this.api.Attach(this.state?.version ?? 0, { signal: attachment.signal });
				for await (const update of updates) {
					if (attachment.signal.aborted) return;
					if (update.snapshot) {
						this.state = normalize(update.snapshot);
						this.emit(nothing(true));
						continue;
					}
					if (!this.state) continue;
					const changed = nothing(false);
					for (const change of update.changes ?? []) this.applyChange(change, changed);
					this.state.version = update.version;
					this.emit(changed);
				}
			} catch (error) {
				if (!attachment.signal.aborted) console.warn("workspace: attach ended", error);
			}
		})();
	}

	/** apply sends commands to the daemon, all or none, and returns the version they made. */
	apply(...commands: Command[]): Promise<number> {
		return this.api.Apply(commands);
	}

	tab(id: string): Tab | undefined {
		return this.state?.tabs.find((tab) => tab.id === id);
	}

	pane(id: string): Pane | undefined {
		return this.state?.panes.find((pane) => pane.id === id);
	}

	/** activeTab is the tab a pane shows. */
	activeTab(pane: string): Tab | undefined {
		const found = this.pane(pane);
		return found ? this.tab(found.active) : undefined;
	}

	job(id: string): Job | undefined {
		return this.state?.jobs.find((job) => job.id === id);
	}

	questions(): Question[] {
		return this.state?.questions ?? [];
	}

	setting(key: string): string {
		return this.state?.settings?.[key] ?? "";
	}

	private emit(changed: Changed): void {
		for (const listener of this.listeners) {
			try {
				listener(changed);
			} catch (error) {
				console.error("workspace listener", error);
			}
		}
	}

	private applyChange(change: Change, changed: Changed): void {
		const state = this.state!;
		if (change.tab) {
			upsert(state.tabs, change.tab, (tab) => tab.id === change.tab!.id);
			changed.tabs.add(change.tab.id);
		} else if (change.tabRemoved) {
			state.tabs = state.tabs.filter((tab) => tab.id !== change.tabRemoved);
			changed.tabs.add(change.tabRemoved);
		} else if (change.pane) {
			const pane: Pane = { ...change.pane, tabs: change.pane.tabs ?? [] };
			upsert(state.panes, pane, (found) => found.id === pane.id);
			changed.panes.add(pane.id);
		} else if (change.activePane) {
			state.activePane = change.activePane;
			changed.activePane = true;
		} else if (change.clipboard) {
			state.clipboard = change.clipboard;
			changed.clipboard = true;
		} else if (change.bookmarks !== undefined) {
			state.bookmarks = change.bookmarks ?? [];
			changed.bookmarks = true;
		} else if (change.stash !== undefined) {
			state.stash = change.stash ?? [];
			changed.stash = true;
		} else if (change.notes !== undefined && change.notes !== null) {
			state.notes = change.notes;
			changed.notes = true;
		} else if (change.theme) {
			applyTheme(state.themes, change.theme);
			changed.themes.add(change.theme.renderer);
		} else if (change.setting) {
			state.settings ??= {};
			if (change.setting.value === "") delete state.settings[change.setting.key];
			else state.settings[change.setting.key] = change.setting.value;
			changed.settings = true;
		} else if (change.connection) {
			upsert(state.connections, change.connection, (found) => found.id === change.connection!.id);
			changed.connections = true;
		} else if (change.connectionRemoved) {
			state.connections = state.connections.filter((found) => found.id !== change.connectionRemoved);
			changed.connections = true;
		} else if (change.pairing) {
			upsert(state.pairings, change.pairing, (found) => found.id === change.pairing!.id);
			changed.pairings = true;
		} else if (change.pairingRemoved) {
			state.pairings = state.pairings.filter((found) => found.id !== change.pairingRemoved);
			changed.pairings = true;
		} else if (change.job) {
			upsert(state.jobs, change.job, (found) => found.id === change.job!.id);
			changed.jobs = true;
		} else if (change.jobRemoved) {
			state.jobs = state.jobs.filter((found) => found.id !== change.jobRemoved);
			changed.jobs = true;
		} else if (change.question) {
			upsert(state.questions, change.question, (found) => found.id === change.question!.id);
			changed.questions = true;
		} else if (change.questionRemoved) {
			state.questions = state.questions.filter((found) => found.id !== change.questionRemoved);
			changed.questions = true;
		}
	}
}

/** normalize turns the snapshot's nulls (Go's nil slices and maps) into empty ones. */
function normalize(snapshot: Snapshot): State {
	return {
		...snapshot,
		panes: (snapshot.panes ?? []).map((pane) => ({ ...pane, tabs: pane.tabs ?? [] })),
		tabs: snapshot.tabs ?? [],
		bookmarks: snapshot.bookmarks ?? [],
		stash: snapshot.stash ?? [],
		themes: snapshot.themes ?? {},
		settings: snapshot.settings ?? {},
		connections: snapshot.connections ?? [],
		pairings: snapshot.pairings ?? [],
		jobs: snapshot.jobs ?? [],
		questions: snapshot.questions ?? [],
	};
}

function upsert<T>(items: T[], item: T, same: (found: T) => boolean): void {
	const index = items.findIndex(same);
	if (index < 0) items.push(item);
	else items[index] = item;
}
