// Terminal tabs: one xterm.js terminal per terminal tab, kept while the tab
// exists and shown in its pane's terminal host while the tab is the one the
// pane shows. Its bytes come from Terminals.Output (opened again when the
// connection comes back: the backlog repaints the screen), what is typed
// goes to Terminals.Write, its size to Terminals.Resize. xterm.js and its
// addons are loaded by index.html as globals.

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

// The parts of xterm.js used here: it comes without types, as globals.
interface XTerm {
	cols: number;
	rows: number;
	element?: HTMLElement;
	unicode?: { activeVersion: string };
	options: Record<string, unknown>;
	loadAddon(addon: unknown): void;
	open(parent: HTMLElement): void;
	write(data: string | Uint8Array): void;
	reset(): void;
	clear(): void;
	focus(): void;
	refresh(start: number, end: number): void;
	clearTextureAtlas?(): void;
	getSelection(): string;
	hasSelection(): boolean;
	dispose(): void;
	onData(listener: (data: string) => void): void;
	onBinary(listener: (data: string) => void): void;
	onResize(listener: (size: { cols: number; rows: number }) => void): void;
	onTitleChange(listener: (title: string) => void): void;
	attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void;
}
interface FitAddon {
	fit(): void;
	proposeDimensions(): { cols: number; rows: number } | undefined;
}
interface XTermGlobals {
	Terminal?: new (options: Record<string, unknown>) => XTerm;
	FitAddon?: { FitAddon: new () => FitAddon };
	Unicode11Addon?: { Unicode11Addon: new () => unknown };
	WebLinksAddon?: { WebLinksAddon: new (handler?: (event: MouseEvent, uri: string) => void) => unknown };
}

/** PathsType is the drag data rows carry: JSON Places. */
export const PathsType = "application/x-commander-paths";

interface Entry {
	tab: string;
	terminal: string;
	pane: string;
	wrap: HTMLElement;
	canvas: HTMLElement;
	banner: HTMLElement;
	term: XTerm;
	fit: FitAddon | null;
	/** output is the Output stream read now; ended once the tab is gone. */
	output: AbortController | null;
	ended: boolean;
	exited: boolean;
	resizeTimer: ReturnType<typeof setTimeout> | undefined;
	/** writing: a Write is in flight; pending, what was typed meanwhile. */
	writing: boolean;
	pending: Uint8Array[];
	titleTimer: ReturnType<typeof setTimeout> | undefined;
	title: string;
}

/** initTerminals sets the terminal hooks. */
export function initTerminals(app: App): void {
	const entries = new Map<string, Entry>();
	const globals = globalThis as unknown as XTermGlobals; // xterm.js's globals, untyped
	let pointer = { x: 120, y: 120 };
	document.addEventListener("dragover", (event) => (pointer = { x: event.clientX, y: event.clientY }), true);
	document.addEventListener("mousemove", (event) => (pointer = { x: event.clientX, y: event.clientY }), true);

	const encoder = new TextEncoder();
	// One write in flight a terminal: the daemon serves calls side by side,
	// so two sent at once can reach the shell swapped ("ecoh" for "echo");
	// what is typed meanwhile goes in the next call, whole and in order.
	const send = (entry: Entry, bytes: Uint8Array) => {
		if (!bytes.length || entry.exited) return;
		if (entry.writing) {
			entry.pending.push(bytes);
			return;
		}
		entry.writing = true;
		app.api.terminals.Write({ terminal: entry.terminal, data: base64(bytes) })
			.catch((error) => console.debug("terminal write:", messageOf(error)))
			.finally(() => {
				entry.writing = false;
				const queued = entry.pending.splice(0);
				if (queued.length) send(entry, concat(queued));
			});
	};
	const write = (entry: Entry, text: string) => {
		if (text) send(entry, encoder.encode(text));
	};
	const writeBinary = (entry: Entry, data: string) => send(entry, Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff));

	const resize = (entry: Entry, now = false) => {
		clearTimeout(entry.resizeTimer);
		const send = () => {
			if (entry.ended || entry.exited || !entry.term.cols || !entry.term.rows) return;
			app.api.terminals.Resize({ terminal: entry.terminal, columns: entry.term.cols, rows: entry.term.rows }).catch(() => {});
		};
		if (now) send();
		else entry.resizeTimer = setTimeout(send, 100);
	};

	const fit = (entry: Entry, focus: boolean) => {
		requestAnimationFrame(() => {
			if (entry.ended || !entry.wrap.classList.contains("active")) return;
			try {
				entry.fit?.fit();
			} catch {
				// a host without a size yet
			}
			requestAnimationFrame(() => {
				try {
					entry.term.clearTextureAtlas?.();
					entry.term.refresh(0, entry.term.rows - 1);
				} catch {
					// disposed meanwhile
				}
				if (focus) entry.term.focus();
				resize(entry);
			});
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
		write(entry, text);
	};

	/** follow reads a terminal's output while its tab exists, opening it again after the connection comes back. */
	const follow = async (entry: Entry) => {
		let fresh = true;
		while (!entry.ended && !entry.exited) {
			if (!app.connection.connected) {
				banner(entry, "connection lost — reconnecting…");
				await waitConnected(app, entry);
				continue;
			}
			const control = new AbortController();
			entry.output = control;
			try {
				const stream = await app.api.terminals.Output(entry.terminal, { signal: control.signal });
				// the stream starts with what the terminal wrote lately: a fresh screen takes it
				if (!fresh) entry.term.reset();
				fresh = false;
				banner(entry, null);
				resize(entry, true);
				for await (const chunk of stream) {
					if (entry.ended) break;
					entry.term.write(chunk);
				}
			} catch (error) {
				if (!entry.ended && !control.signal.aborted) console.debug("terminal output:", messageOf(error));
			} finally {
				if (entry.output === control) entry.output = null;
			}
			if (entry.ended || entry.exited || control.signal.aborted) return;
			// the stream ended: the terminal exited (its tab tells soon), or the connection was cut
			await sleep(500);
			if (app.connection.connected) return;
		}
	};

	/** fontSize is the terminals' text size, px: the web's terminal text size setting of xterm's 13. */
	const fontSize = () => Math.round((terminalBase * textSizeOf(app.workspace.state?.settings?.[terminalTextSizeKey(webRenderer)])) / 100);
	let sized = 0;

	const create = (tab: Tab, terminal: string): Entry | null => {
		const Terminal = globals.Terminal;
		if (!Terminal) {
			console.error("xterm.js is not loaded");
			return null;
		}
		const wrap = make("div", { className: "term-wrap" });
		wrap.dataset.tab = tab.id;
		const canvas = make("div", { className: "term-canvas" });
		const bannerElement = make("div", { className: "term-banner" });
		bannerElement.hidden = true;
		wrap.append(canvas, bannerElement);
		const term = new Terminal({
			fontFamily: '"GoFramework Code", ui-monospace, monospace',
			fontSize: fontSize(),
			theme: { background: "#000000" },
			cursorBlink: true,
			scrollback: 2000,
			allowProposedApi: true,
		});
		const fitAddon = globals.FitAddon ? new globals.FitAddon.FitAddon() : null;
		if (fitAddon) term.loadAddon(fitAddon);
		if (globals.Unicode11Addon) {
			try {
				term.loadAddon(new globals.Unicode11Addon.Unicode11Addon());
				if (term.unicode) term.unicode.activeVersion = "11";
			} catch (error) {
				console.debug("unicode11:", messageOf(error));
			}
		}
		if (globals.WebLinksAddon) {
			try {
				term.loadAddon(new globals.WebLinksAddon.WebLinksAddon((_event, uri) => window.open(uri, "_blank", "noopener")));
			} catch (error) {
				console.debug("web links:", messageOf(error));
			}
		}
		const entry: Entry = {
			tab: tab.id, terminal, pane: tab.pane, wrap, canvas, banner: bannerElement, term, fit: fitAddon, output: null,
			ended: false, exited: false, resizeTimer: undefined, writing: false, pending: [], titleTimer: undefined, title: tab.title ?? "",
		};
		term.attachCustomKeyEventHandler((event) => {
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
		});
		term.onData((data) => write(entry, data));
		term.onBinary((data) => writeBinary(entry, data));
		term.onResize(() => resize(entry));
		term.onTitleChange((title) => {
			if (!title || title === entry.title) return;
			clearTimeout(entry.titleTimer);
			entry.titleTimer = setTimeout(() => {
				entry.title = title;
				void app.workspace.apply({ setTab: { tab: entry.tab, title } }).catch(() => {});
			}, 300);
		});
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
		new ResizeObserver(() => {
			if (wrap.classList.contains("active")) fit(entry, false);
		}).observe(wrap);
		entries.set(tab.id, entry);
		return entry;
	};

	/** terminalItems are a terminal's menu: copy, paste, clear the scrollback, close. */
	const terminalItems = (entry: Entry): MenuItem[] => menuItems<"terminal", MenuItem>("terminal", {
		copy: { disabled: !entry.term.hasSelection(), onClick: () => copySelection(entry) },
		paste: { onClick: () => void paste(entry) },
		clearScrollback: { onClick: () => entry.term.clear() },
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
		entry.output?.abort();
		clearTimeout(entry.resizeTimer);
		clearTimeout(entry.titleTimer);
		try {
			entry.term.dispose();
		} catch {
			// gone already
		}
		entry.wrap.remove();
	};

	const showExited = (entry: Entry, tab: Tab) => {
		if (entry.exited || !tab.terminal?.exited) return;
		entry.exited = true;
		entry.output?.abort();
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
			entry.term.open(entry.canvas);
			try {
				entry.fit?.fit();
			} catch {
				// laid out later
			}
			showExited(entry, tab);
			if (!entry.exited) void follow(entry);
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
				for (const entry of entries.values()) {
					entry.term.options.fontSize = size;
					if (entry.wrap.classList.contains("active")) fit(entry, false);
				}
			}
		}
	});

	window.addEventListener("resize", () => {
		for (const entry of entries.values()) if (entry.wrap.classList.contains("active")) fit(entry, false);
	});
}

/** estimateSize guesses a terminal's columns and rows from the host it will fill, before xterm measures it. */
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

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** base64 writes bytes as encoding/json reads a []byte. */
function base64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

/** concat joins byte chunks into one. */
function concat(chunks: Uint8Array[]): Uint8Array {
	const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
	let at = 0;
	for (const chunk of chunks) {
		joined.set(chunk, at);
		at += chunk.length;
	}
	return joined;
}
