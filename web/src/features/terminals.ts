// Terminal tabs: one terminal per terminal tab, goframework's web terminal
// (terminal-web: its component, terminal.js, which index.html loads as the
// global GoFrameworkTerminal), kept while the tab exists and shown in its
// pane's terminal host while the tab is the one the pane shows. The
// terminal's screen runs in commander-wui's server (GET /terminal, a
// WebSocket a tab), fed by the daemon's Terminals.Output: the page gets the
// rows that changed, and its keys, pastes and size go back through the
// server to Terminals.Write and Resize. When the connection is lost the
// terminal connects again: the daemon's backlog repaints the screen.

import type { App } from "../app.ts";
import type { Place, Tab } from "../commanderapi.ts";
import { base } from "../places.ts";
import { failed } from "../dialogs.ts";
import { shellQuote } from "./argv.ts";
import { byId, make, messageOf } from "./dom.ts";
import { sessionEnded } from "./session.ts";
import { showMenu, type MenuItem } from "./menu.ts";
import { menuItems, say } from "../uitable.ts";
import { chordOf, inTerminal } from "../panes/keytable.ts";
import { webRenderer } from "./themes.ts";
import { terminalBase, terminalTextSizeKey, textSizeOf } from "./textsize.ts";

/** Term is the part of terminal-web's terminal used here (terminal.js comes without types). */
export interface Term {
	readonly element: HTMLElement;
	readonly columns: number;
	readonly rows: number;
	connect(url?: string): void;
	disconnect(): void;
	focus(): void;
	fit(): void;
	setFont(font: { family?: string; size?: number; lineHeight?: number }): void;
	hasSelection(): boolean;
	getSelection(): string;
	paste(text: string): void;
	type(text: string): void;
	clearScrollback(): void;
	text(): string;
	dispose(): void;
}

/** TermOptions are terminal-web's mount options used here. */
export interface TermOptions {
	fontFamily: string;
	fontSize: number;
	lineHeight: number;
	theme: { foreground?: string; background?: string; cursor?: string };
	dark: boolean;
	cursorBlink: boolean;
	links: "modifier" | "click";
	label: string;
	keys(event: KeyboardEvent): boolean;
	copy(text: string, source: "selection" | "program"): void;
	onTitle(title: string): void;
	onEnd(status: number, why: string): void;
	onState(state: "connecting" | "connected" | "disconnected" | "ended"): void;
}

interface TermGlobals {
	GoFrameworkTerminal?: { mount(element: HTMLElement, options: TermOptions): Term };
}

/** terminalURL is a terminal's WebSocket on commander-wui's server. */
export const terminalURL = (terminal: string) => `/terminal?id=${encodeURIComponent(terminal)}`;

/** The terminals' face, as before: GoFramework Code, light on black. */
export const terminalFont = '"GoFramework Code", ui-monospace, monospace';
const terminalTheme = { background: "#000000", foreground: "#e5e5e5", cursor: "#e5e5e5" };

/** PathsType is the drag data rows carry: JSON Places. */
export const PathsType = "application/x-commander-paths";

interface Entry {
	tab: string;
	terminal: string;
	pane: string;
	wrap: HTMLElement;
	host: HTMLElement;
	banner: HTMLElement;
	term: Term;
	/** ended once the tab is gone; exited once its terminal has. */
	ended: boolean;
	exited: boolean;
	/** attaching: waiting to connect again. */
	attaching: boolean;
	titleTimer: ReturnType<typeof setTimeout> | undefined;
	title: string;
}

/** initTerminals sets the terminal hooks. */
export function initTerminals(app: App): void {
	const entries = new Map<string, Entry>();
	const globals = globalThis as unknown as TermGlobals; // terminal.js's global, untyped
	let pointer = { x: 120, y: 120 };
	document.addEventListener("dragover", (event) => (pointer = { x: event.clientX, y: event.clientY }), true);
	document.addEventListener("mousemove", (event) => (pointer = { x: event.clientX, y: event.clientY }), true);

	/** write types text into the terminal, as it is (a place's name or path). */
	const write = (entry: Entry, text: string) => {
		if (text && !entry.exited) entry.term.type(text);
	};

	const fit = (entry: Entry, focus: boolean) => {
		requestAnimationFrame(() => {
			if (entry.ended || !entry.wrap.classList.contains("active")) return;
			entry.term.fit();
			if (focus) entry.term.focus();
		});
	};

	const banner = (entry: Entry, text: string | null) => {
		entry.banner.hidden = text === null;
		entry.banner.textContent = text ?? "";
	};

	const close = (entry: Entry) => {
		void app.workspace.apply({ closeTab: entry.tab }).catch((error) => failed("close the terminal", error));
	};

	const copySelection = (entry: Entry) => {
		const selection = entry.term.getSelection();
		if (!selection) return false;
		void app.workspace.apply({ setClipboard: { text: selection } }).catch(() => {});
		navigator.clipboard?.writeText(selection).catch(() => {});
		return true;
	};

	const paste = async (entry: Entry) => {
		let text = app.workspace.state?.clipboard?.text ?? "";
		if (!text && navigator.clipboard) {
			try {
				text = await navigator.clipboard.readText();
			} catch {
				// the browser keeps its clipboard to itself
			}
		}
		if (text && !entry.exited) entry.term.paste(text);
	};

	/** attach connects the terminal to its screen on the server, once the connection to the daemon is there. */
	const attach = async (entry: Entry) => {
		if (entry.attaching) return;
		entry.attaching = true;
		try {
			while (!entry.ended && !entry.exited && !app.connection.connected) {
				banner(entry, "connection lost — reconnecting…");
				await waitConnected(app, entry);
				if (sessionEnded()) return;
			}
			if (entry.ended || entry.exited) return;
			banner(entry, null);
			entry.term.connect(terminalURL(entry.terminal));
		} finally {
			entry.attaching = false;
		}
	};

	/** lost: the terminal's connection ended without the terminal exiting: connect again after a moment. */
	const lost = (entry: Entry) => {
		if (entry.ended || entry.exited) return;
		banner(entry, "connection lost — reconnecting…");
		setTimeout(() => void attach(entry), 500);
	};

	/** fontSize is the terminals' text size, px: the web's terminal text size setting of 13. */
	const fontSize = () => Math.round((terminalBase * textSizeOf(app.workspace.state?.settings?.[terminalTextSizeKey(webRenderer)])) / 100);
	let sized = 0;

	const create = (tab: Tab, terminal: string): Entry | null => {
		const component = globals.GoFrameworkTerminal;
		if (!component) {
			console.error("terminal.js is not loaded");
			return null;
		}
		const wrap = make("div", { className: "term-wrap" });
		wrap.dataset.tab = tab.id;
		const host = make("div", { className: "term-canvas" });
		const bannerElement = make("div", { className: "term-banner" });
		bannerElement.hidden = true;
		wrap.append(host, bannerElement);
		let entry: Entry; // set below, before any of the terminal's callbacks can run
		const term = component.mount(host, {
			fontFamily: terminalFont,
			fontSize: fontSize(),
			lineHeight: 1.2,
			theme: terminalTheme,
			dark: true,
			cursorBlink: true,
			links: "modifier", // Ctrl or Cmd+click opens a link (the owner, 2026-11-13)
			label: tab.title || "Terminal",
			keys: (event) => {
				if (event.type !== "keydown") return true;
				// a terminal that exited closes with any key
				if (entry.exited) {
					event.preventDefault();
					close(entry);
					return false;
				}
				const ctrlShift = event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
				const key = event.key.toLowerCase();
				if (ctrlShift && key === "c") {
					if (copySelection(entry)) event.preventDefault();
					return false;
				}
				if (ctrlShift && key === "v") {
					event.preventDefault();
					void paste(entry);
					return false;
				}
				// commander's from inside a terminal: its commands' menu, the terminal text size (the page's dispatcher takes them)
				if (inTerminal.has(chordOf(event))) return false;
				return true;
			},
			copy: (text, source) => {
				if (source === "selection") {
					void app.workspace.apply({ setClipboard: { text } }).catch(() => {});
				}
				navigator.clipboard?.writeText(text).catch(() => {});
			},
			onTitle: (title) => {
				if (!title || title === entry.title) return;
				clearTimeout(entry.titleTimer);
				entry.titleTimer = setTimeout(() => {
					entry.title = title;
					void app.workspace.apply({ setTab: { tab: entry.tab, title } }).catch(() => {});
				}, 300);
			},
			// the end: the terminal exited (status 0, nothing said: its tab tells, showExited), or the server lost
			// the daemon or is going away (connect again)
			onEnd: (status, why) => {
				if (status !== 0 || why) {
					console.debug("terminal:", why);
					lost(entry);
				}
			},
			onState: (state) => {
				if (state === "disconnected") lost(entry);
			},
		});
		entry = {
			tab: tab.id, terminal, pane: tab.pane, wrap, host, banner: bannerElement, term, ended: false, exited: false,
			attaching: false, titleTimer: undefined, title: tab.title ?? "",
		};
		wrap.addEventListener("mousedown", () => {
			if (app.workspace.state?.activePane !== entry.pane) void app.workspace.apply({ activatePane: entry.pane }).catch(() => {});
		});
		wrap.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			event.stopPropagation();
			showMenu(event.clientX, event.clientY, terminalItems(entry));
		}, true);
		wrap.addEventListener("dragover", (event) => {
			if (event.dataTransfer?.types.includes(PathsType)) {
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
			}
		});
		wrap.addEventListener("drop", (event) => {
			const raw = event.dataTransfer?.getData(PathsType);
			if (!raw) return;
			event.preventDefault();
			let places: Place[] = [];
			try {
				places = JSON.parse(raw) as Place[];
			} catch {
				return;
			}
			dropMenu(entry, places, event.clientX, event.clientY);
		});
		entries.set(tab.id, entry);
		return entry;
	};

	/** terminalItems are a terminal's menu: copy, paste, clear the scrollback, close. */
	const terminalItems = (entry: Entry): MenuItem[] => menuItems<"terminal", MenuItem>("terminal", {
		copy: { disabled: !entry.term.hasSelection(), onClick: () => copySelection(entry) },
		paste: { onClick: () => void paste(entry) },
		clearScrollback: { onClick: () => entry.term.clearScrollback() },
		close: { onClick: () => close(entry) },
	}, { separator: true });

	/** placeItems are what a terminal does with places (dropped on it, or the other pane's): paste their names or paths,
	 * upload them to an SSH terminal's host. */
	const placeItems = (entry: Entry, places: Place[]): MenuItem[] => {
		const tab = app.workspace.tab(entry.tab);
		const remote = !!tab?.terminal?.host;
		const none = places.length === 0;
		return menuItems<"terminalPlaces", MenuItem>("terminalPlaces", {
			pasteName: { disabled: none, onClick: () => write(entry, places.map((place) => shellQuote(base(place))).join(" ") + " ") },
			pastePath: { disabled: none, onClick: () => write(entry, places.map((place) => shellQuote(place.path)).join(" ") + " ") },
			upload: {
				disabled: !remote || none,
				title: remote ? `copy to ${tab?.terminal?.host}'s home folder` : "the terminal is on this machine: nothing to upload",
				onClick: () => void upload(entry, places),
			},
		}, { separator: true });
	};

	/** dropMenu asks what to do with places dropped on a terminal, as the old UI did. */
	const dropMenu = (entry: Entry, places: Place[], x: number, y: number) => {
		if (places.length === 0) return;
		showMenu(x, y, placeItems(entry, places));
	};

	const upload = async (entry: Entry, places: Place[]) => {
		const dialog = byId<HTMLDialogElement>("upload-dialog");
		byId("upload-dialog-files").replaceChildren(...places.map((place) => make("li", { text: place.path })));
		byId("upload-dialog-msg").textContent = say("upload.files", { count: places.length, files: places.length === 1 ? "file" : "files" }).text;
		dialog.showModal();
		try {
			await app.api.terminals.Upload({ terminal: entry.terminal, places });
		} catch (error) {
			await failed("upload failed", error);
		} finally {
			if (dialog.open) dialog.close();
		}
	};

	const dispose = (entry: Entry) => {
		entry.ended = true;
		entries.delete(entry.tab);
		clearTimeout(entry.titleTimer);
		try {
			entry.term.dispose();
		} catch (error) {
			console.debug("terminal dispose:", messageOf(error));
		}
		entry.wrap.remove();
	};

	const showExited = (entry: Entry, tab: Tab) => {
		if (entry.exited || !tab.terminal?.exited) return;
		entry.exited = true;
		const code = tab.terminal.exitCode ?? 0;
		banner(entry, `[exited with code ${code}] — press any key to close`);
	};

	app.hooks.showTerminal = (pane, tabID, host) => {
		const tab = app.workspace.tab(tabID);
		const terminal = tab?.terminal?.id;
		if (!tab || !terminal) return;
		for (const other of entries.values()) {
			if (other.pane === pane && other.tab !== tabID) other.wrap.classList.remove("active");
		}
		let entry = entries.get(tabID) ?? null;
		const fresh = !entry;
		if (!entry) entry = create(tab, terminal);
		if (!entry) return;
		entry.pane = pane;
		if (entry.wrap.parentElement !== host) host.appendChild(entry.wrap);
		const was = entry.wrap.classList.contains("active");
		entry.wrap.classList.add("active");
		if (fresh) {
			entry.term.fit();
			showExited(entry, tab);
			if (!entry.exited) void attach(entry);
		}
		if (!was) fit(entry, app.workspace.state?.activePane === pane);
	};

	app.hooks.hideTerminal = (pane) => {
		for (const entry of entries.values()) {
			if (entry.pane === pane) entry.wrap.classList.remove("active");
		}
	};

	app.hooks.focusTerminal = (pane) => {
		for (const entry of entries.values()) {
			if (entry.pane === pane && entry.wrap.classList.contains("active")) entry.term.focus();
		}
	};

	app.hooks.openTerminal = (pane, folder, host) => {
		const size = estimateSize(document.getElementById(`term-${pane}`) ?? document.getElementById(`list-${pane}`));
		const request = { pane, columns: size.columns, rows: size.rows, ...(host ? { host } : {}), ...(folder && !host ? { folder } : {}) };
		app.api.terminals.Open(request).catch((error) => failed(host ? `open a terminal on ${host}` : "open a terminal", error));
	};

	app.hooks.terminalMenu = (pane, x, y, places) => {
		const entry = [...entries.values()].find((found) => found.pane === pane && found.wrap.classList.contains("active"));
		if (!entry) return false;
		showMenu(x, y, [...terminalItems(entry), { separator: true }, ...placeItems(entry, places)]);
		return true;
	};

	app.hooks.dropOnTerminal = (terminal, places) => {
		const entry = entries.get(terminal) ?? [...entries.values()].find((found) => found.terminal === terminal);
		if (entry) dropMenu(entry, places, pointer.x, pointer.y);
	};

	app.workspace.listen((changed) => {
		const state = app.workspace.state;
		if (!state) return;
		if (changed.whole || changed.tabs.size > 0) {
			for (const entry of [...entries.values()]) {
				const tab = app.workspace.tab(entry.tab);
				if (!tab || tab.kind !== "terminal" || tab.terminal?.id !== entry.terminal) dispose(entry);
				else showExited(entry, tab);
			}
		}
		// the terminal text size (Settings, Ctrl+Shift+= / - / 0): every terminal at once, fitted again
		if (changed.whole || changed.settings) {
			const size = fontSize();
			if (size !== sized) {
				sized = size;
				for (const entry of entries.values()) entry.term.setFont({ size });
			}
		}
	});
}

/** estimateSize guesses a terminal's columns and rows from the host it will fill, before the terminal measures it. */
function estimateSize(host: HTMLElement | null): { columns: number; rows: number } {
	const rect = host?.getBoundingClientRect();
	if (!rect || rect.width < 50 || rect.height < 50) return { columns: 80, rows: 24 };
	return { columns: Math.max(20, Math.floor(rect.width / 7.8)), rows: Math.max(5, Math.floor(rect.height / 17)) };
}

function waitConnected(app: App, entry: { ended: boolean }): Promise<void> {
	return new Promise((resolve) => {
		const check = () => {
			if (sessionEnded()) return; // the session is over: no connection comes back, the polling stops
			if (entry.ended || app.connection.connected) resolve();
			else setTimeout(check, 500);
		};
		check();
	});
}
