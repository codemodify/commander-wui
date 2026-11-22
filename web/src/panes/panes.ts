// The two panes: their tabs, path rows, toolbars and file lists, the stash
// in the header, the footer's shortcuts, and the page's keys. initPanes
// makes them and follows the workspace.

import { panes as paneIDs, type App, type PaneID } from "../app.ts";
import type { ArchiveFormat, SourceDescription } from "../commanderapi.ts";
import { Actions } from "./actions.ts";
import { Chrome } from "./chrome.ts";
import { buildFooter, paintFooterWords } from "./footer.ts";
import { wireKeys } from "./keys.ts";
import { wireMenu } from "./menu.ts";
import { PaneView } from "./pane.ts";
import { archiveExtensions, packFormats } from "./rules.ts";
import { DefaultColumns, type Column, type Shared } from "./shared.ts";
import { Stash } from "./stash.ts";

export function initPanes(app: App): void {
	wireMenu();
	const views = new Map<PaneID, PaneView>();
	const chromes = new Map<PaneID, Chrome>();
	let pending: PaneID | null = null;
	let os = "";
	let archives: Promise<string[]> | null = null;
	let formats: Promise<ArchiveFormat[]> | null = null;

	const shared: Shared = {
		app,
		columns: DefaultColumns,
		activePane: () => pending ?? ((app.workspace.state?.activePane as PaneID) || "left"),
		activate: (pane) => {
			if (shared.activePane() === pane) return;
			// the keys go to the pane asked for at once; the workspace says so a moment later
			pending = pane;
			renderActive();
			app.workspace.apply({ activatePane: pane }).catch((error) => {
				pending = null;
				renderActive();
				console.warn("activate pane:", error);
			});
		},
		pane: (id) => views.get(id)!,
		archives: () => {
			archives ??= (app.hooks.sources?.() ?? Promise.resolve([] as SourceDescription[])).then(archiveExtensions, (error) => {
				archives = null;
				console.warn("sources:", error);
				return [];
			});
			return archives;
		},
		packFormats: () => {
			formats ??= (app.hooks.sources?.() ?? Promise.resolve([] as SourceDescription[])).then(packFormats, (error) => {
				formats = null;
				console.warn("sources:", error);
				return [];
			});
			return formats;
		},
		os: () => os,
	};

	// the sources, once per connection, unless the features' part offers them
	let sources: Promise<SourceDescription[]> | null = null;
	app.hooks.sources ??= () => {
		sources ??= app.api.connections.Sources().then((found) => found ?? [], (error) => {
			sources = null;
			throw error;
		});
		return sources;
	};

	const actions = new Actions(shared);
	for (const id of paneIDs) {
		const view = new PaneView(id, shared);
		views.set(id, view);
		chromes.set(id, new Chrome(shared, actions, view));
	}
	const stash = new Stash(app);
	const active = () => shared.activePane();
	buildFooter({
		"footer.F1": () => void actions.properties(active()),
		"footer.F2": () => void actions.rename(active()),
		"footer.F3": () => actions.view(active()),
		"footer.F4": () => actions.edit(active()),
		"footer.F5": () => void actions.transfer(active(), "copy"),
		"footer.F6": () => void actions.transfer(active(), "move"),
		"footer.F7": () => void actions.make(active(), "folder"),
		"footer.F8": () => void actions.remove(active(), shared.pane(active()).targets()),
		"footer.F9": () => app.hooks.showJobs?.(),
		"footer.F10": () => app.hooks.showPairings?.(),
	});
	wireKeys(shared, actions, (id) => chromes.get(id)!);

	function renderActive(): void {
		for (const id of paneIDs) views.get(id)!.el.section.classList.toggle("active", shared.activePane() === id);
	}

	function syncPane(id: PaneID): void {
		views.get(id)!.sync();
		chromes.get(id)!.render();
	}

	app.hooks.refreshPane = (pane) => views.get(pane as PaneID)?.refresh();
	app.hooks.repaintPanes = () => {
		for (const view of views.values()) view.schedulePaint();
	};
	app.hooks.focusPane = (pane) => {
		const id = pane as PaneID;
		if (!views.has(id)) return;
		shared.activate(id);
		if (app.workspace.activeTab(id)?.kind === "terminal") app.hooks.focusTerminal?.(id);
		else (document.activeElement as HTMLElement | null)?.blur?.();
	};

	app.workspace.listen((changed) => {
		if (changed.whole) {
			archives = null;
			formats = null;
			sources = null;
			// the kinds written known before a menu asks (menus cannot wait)
			actions.packable();
		}
		if (changed.whole || changed.activePane) {
			pending = null;
			renderActive();
		}
		if (changed.whole || changed.tabs.size > 0 || changed.panes.size > 0 || changed.clipboard) {
			for (const id of paneIDs) syncPane(id);
		}
		if (changed.whole || changed.stash) stash.render();
		// F8's word follows the setting and the active pane's place (the owner, 2026-11-21)
		paintFooterWords((condition) => condition === "deleteForGood" && actions.deleteForGood(active()));
		if (changed.whole || changed.settings) for (const id of paneIDs) chromes.get(id)!.render();
	});

	void loadColumns().then((columns) => {
		shared.columns = columns;
		for (const id of paneIDs) views.get(id)!.arrange(true);
	});
	app.api.daemon.Info().then((info) => {
		os = info.os;
		if (os === "windows") for (const id of paneIDs) chromes.get(id)!.render();
	}, () => {});
	stash.render();
}

/** loadColumns reads the column model the web server serves. */
async function loadColumns(): Promise<Column[]> {
	try {
		const response = await fetch("/columns.json");
		if (response.ok) {
			const columns = (await response.json()) as Column[];
			if (Array.isArray(columns) && columns.length) return columns;
		}
	} catch (error) {
		console.warn("columns:", error);
	}
	return DefaultColumns;
}
