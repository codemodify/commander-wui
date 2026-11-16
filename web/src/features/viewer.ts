// The quick viewer (Ctrl+Q): a file shown in the other pane's
// .quick-viewer, over its tabs and list. A text file, or a binary one's
// bytes in hex under what Files.Inspect says of it, shows as
// terminal-ui-widgets' Viewer shows one in the terminal UI, the web's own
// (viewerfile.ts): read a page at a time through Files.Read, of any size;
// wrapped or cut (scrolled sideways), hex, line numbers; searched forward
// or backward, for text or a regular expression, ignoring case, in the
// background with its progress and Stop; go to a line, an offset, a
// percent. Those are the ☰ menu's in the viewer's header (uitable.ts's
// viewer menu), the terminal UI's rows; the keys stay with the panes (the
// web's keymap is unchanged): the viewer is driven by its menu, the wheel
// and its bar. Images and PDFs come from the web server's /files;
// Markdown is the daemon's HTML (Files.Markdown, safe to show).
//
// A text is held by commanderd as a view (Files.View, open while the file
// shows): its language, found from its name and first bytes or chosen in
// the ☰'s language, is in the status line. Two toggles in the header, off
// until asked (the owner, 2026-11-14: on demand): the syntax colours
// (viewercolours.ts: commanderd lexes what shows, the page draws each kind
// in its theme's colour) and, for JSON and XML, the format for reading: a
// second view, the file laid out by commanderd into a temporary file as it
// reads it (its progress in the status line, Stop), which the viewer then
// pages through as a file of its own; the file itself is never changed.
// Hex ignores both. The viewer takes the focus by a click into it or by Tab
// (it takes the covered pane's place in the focus order; the owner,
// 2026-11-15): then the arrows, the pages, Home and End scroll it, F
// toggles the format and S the colours (or the status line says why not),
// Escape and Tab give the keys back to the pane whose file it shows; a pane
// with the keys keeps its own F and S (type-to-search).

import type { App } from "../app.ts";
import { other, panes } from "../app.ts";
import type { Place, ViewUpdate } from "../commanderapi.ts";
import { failed, inputFor, viewerSearch, type ViewerSearchAnswer } from "../dialogs.ts";
import { hideMenu, menuOpen, separator, showMenuBelow, type MenuItem } from "../panes/menu.ts";
import { base, same } from "../places.ts";
import { button, menuItems } from "../uitable.ts";
import { displayOf } from "./display.ts";
import { byId, make, messageOf } from "./dom.ts";
import { humanSize } from "./format.ts";
import { FileView, Stopped, formatCount, hexDigits, hexOffset, hexPerRow, parseLine, parseOffset, parsePercent, type Frame, type Search } from "./viewerfile.ts";
import { filesURL, kindOf, looksBinary } from "./viewerkind.ts";
import { Colouring, kindName, pieces, statusMode } from "./viewercolours.ts";

const kinds = ["binary", "qv-text", "qv-md", "qv-image", "qv-pdf"];
const rowHeight = 17;
/** wholeLimit is the most of an archive's file read whole (it reads only in order). */
const wholeLimit = 64 << 20;

/** Prefs are what a pane's viewer keeps from file to file: wrap and line numbers, as the terminal UI's keeps its line numbers. */
interface Prefs {
	wrap: boolean;
	numbers: boolean;
	/** colours: the syntax colours were asked for, kept on for the next file with a language. */
	colours: boolean;
}

/**
 * TextView is a text, or bytes in hex, in a viewer's body: the rows that
 * show, the bar, the status line; the menu's commands.
 */
class TextView {
	view: FileView;
	private readonly lines: HTMLElement;
	private readonly bar: HTMLElement;
	private readonly thumb: HTMLElement;
	private readonly where: HTMLElement;
	private readonly busyText: HTMLElement;
	private readonly messageText: HTMLElement;
	private readonly stop: HTMLButtonElement;
	private readonly mode: HTMLElement;
	private readonly observer: ResizeObserver;
	private charWidth = 7.2;
	private queue: Promise<void> = Promise.resolve();
	private painting = false;
	private again = false;
	private closed = false;
	private wheelRows = 0;
	private wheelLeft = 0;
	private wheelQueued = false;
	private barPercent: number | null = null;
	private countTimer = 0;
	/** search is the last search asked for; busy what runs (a search, a count of lines to go to one). */
	search: Search | null = null;
	private busy: { text: string; progress: number; control: AbortController } | null = null;
	private message = "";
	private frame: Frame | null = null;
	/** revealMark has the next frame scroll the cut lines sideways to show the match, as reveal does. */
	private revealMark = false;
	/** colouring colours the text (null: plain); language and formatted are what the status line tells. */
	private colouring: Colouring | null = null;
	language = "";
	formatted = false;
	/** onHex is told when hex turns on or off (the header's toggles dim). */
	onHex: () => void = () => {};
	private readonly parts: HTMLElement[];

	readonly body: HTMLElement;
	readonly prefs: Prefs;

	constructor(body: HTMLElement, read: (offset: number, limit: number, signal?: AbortSignal) => Promise<Uint8Array>, size: number, prefs: Prefs, hex: boolean) {
		this.body = body;
		this.prefs = prefs;
		this.view = new FileView(read, size);
		this.view.wrap = prefs.wrap;
		this.view.numbers = prefs.numbers;
		this.view.hex = hex;
		this.view.onCount = () => this.countMoved();
		this.lines = make("div", { className: "qv-lines" });
		this.thumb = make("div", { className: "qv-thumb" });
		this.bar = make("div", { className: "qv-bar", title: "The place in the file: click or drag to go there" }, this.thumb);
		this.where = make("span", { className: "qv-where" });
		this.busyText = make("span", { className: "qv-busy" });
		this.messageText = make("span", { className: "qv-message" });
		const def = button("quickViewer.stop");
		this.stop = make("button", { text: def.text, title: def.title });
		this.stop.type = "button";
		this.stop.dataset.ui = "quickViewer.stop";
		this.stop.hidden = true;
		this.stop.onclick = () => this.stopBusy("Search stopped");
		this.mode = make("span", { className: "qv-mode" });
		this.parts = [
			make("div", { className: "qv-view" }, this.lines, this.bar),
			make("div", { className: "qv-status" }, this.where, this.busyText, this.messageText, this.stop, this.mode),
		];
		body.append(...this.parts);
		this.lines.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
		this.bar.addEventListener("pointerdown", (event) => this.barDown(event));
		this.observer = new ResizeObserver(() => this.measure());
		this.observer.observe(this.lines);
		this.measure();
	}

	/** close stops what runs. */
	close(): void {
		this.closed = true;
		this.observer.disconnect();
		this.busy?.control.abort();
		this.view.stopCount();
		clearTimeout(this.countTimer);
		this.colouring?.close();
	}

	/**
	 * setSource pages other bytes in this same view (the file's own, or its
	 * layout for reading: the owner, 2026-11-15, one quick viewer, never a
	 * second under it), from their top, wrap and line numbers kept, hex
	 * off, the search and what runs dropped.
	 */
	setSource(read: (offset: number, limit: number, signal?: AbortSignal) => Promise<Uint8Array>, size: number): Promise<void> {
		return this.run(async () => {
			this.busy?.control.abort();
			this.busy = null;
			this.view.stopCount();
			const old = this.view;
			const view = new FileView(read, size);
			view.wrap = old.wrap;
			view.numbers = old.numbers;
			view.onCount = () => this.countMoved();
			this.view = view;
			this.search = null;
			this.frame = null;
		}).then(() => this.measure());
	}

	/** setColouring colours the text by colouring (null: plain), the one before closed. */
	setColouring(colouring: Colouring | null): void {
		this.colouring?.close();
		this.colouring = colouring;
		this.paint();
	}

	get coloured(): boolean {
		return this.colouring !== null;
	}

	/** busyWith shows a long job of the viewer's own (a layout for reading) in the status line, with Stop; null: none. */
	busyWith(text: string | null, progress = 0, stop?: () => void): void {
		if (text === null) {
			this.busy = null;
		} else {
			const control = this.busy?.control ?? new AbortController();
			if (stop && !this.busy) control.signal.addEventListener("abort", stop);
			this.busy = { text, progress, control };
		}
		this.status();
	}

	/** say puts a message in the status line. */
	say(message: string): void {
		this.message = message;
		this.status();
	}

	/** run runs a change of the view after the ones before it, then paints. */
	private run(change: () => Promise<void>): Promise<void> {
		const next = this.queue.then(async () => {
			if (this.closed) return;
			try {
				await change();
			} catch (error) {
				if (!(error instanceof Stopped)) this.message = messageOf(error);
			}
			this.paint();
		});
		this.queue = next;
		return next;
	}

	/** measure takes the area's size: its rows and columns. */
	private measure(): void {
		if (this.closed || !this.lines.isConnected || this.lines.clientHeight === 0) return;
		const probe = make("span", { text: "0".repeat(100) });
		probe.style.visibility = "hidden";
		probe.style.position = "absolute";
		this.lines.appendChild(probe);
		this.charWidth = probe.getBoundingClientRect().width / 100 || this.charWidth;
		probe.remove();
		void this.run(async () => {
			const rows = Math.max(1, Math.floor((this.lines.clientHeight - 8) / rowHeight));
			const total = Math.floor((this.lines.clientWidth - 24) / this.charWidth);
			const digits = hexDigits(this.view.size);
			const columns = Math.max(8, total - (this.view.numbers ? this.gutter() + 3 : 0));
			await this.view.setLayout(columns, rows, hexPerRow(total, digits));
		});
	}

	/** gutter is the line numbers' width in characters. */
	private gutter(): number {
		const most = Math.max(this.view.index.estimate(this.view.size), 9999);
		return String(most).length;
	}

	/** paint draws the view as it is now (a paint asked for while one runs runs after it). */
	paint(): void {
		if (this.painting) {
			this.again = true;
			return;
		}
		this.painting = true;
		void (async () => {
			try {
				do {
					this.again = false;
					if (this.closed) return;
					const frame = await this.view.frame();
					if (this.closed) return;
					this.frame = frame;
					this.draw(frame);
				} while (this.again);
			} catch (error) {
				if (!(error instanceof Stopped)) this.message = "Read: " + messageOf(error);
				this.status();
			} finally {
				this.painting = false;
			}
		})();
	}

	private draw(frame: Frame): void {
		const view = this.view;
		this.lines.classList.toggle("cut", !view.wrap && !view.hex);
		this.lines.classList.toggle("numbered", view.numbers && !view.hex);
		const match = view.match;
		const rows: HTMLElement[] = [];
		if (frame.kind === "hex") {
			for (const row of frame.rows) {
				const marked = !!match && match[0] < row.start + row.bytes.length && match[1] > row.start;
				rows.push(make("div", { className: "qv-row" + (marked ? " qv-marked" : "") },
					make("span", { className: "qv-hex-off", text: row.offset }), "  " + row.hex + " ",
					make("span", { className: "qv-hex-bar", text: "│" }), row.ascii, make("span", { className: "qv-hex-bar", text: "│" })));
			}
			delete this.lines.dataset.line;
			this.lines.dataset.offset = String(view.top);
		} else {
			const width = this.gutter();
			frame.rows.forEach((row, index) => {
				const line = make("div", { className: "qv-row" });
				if (view.numbers) {
					const number = frame.lines[index];
					const shown = number === null || number === undefined ? "" : (frame.exact ? "" : "~") + number;
					line.appendChild(make("span", { className: "qv-num", text: shown, style: `min-width:${width + 1}ch` }));
				}
				const text = make("span", { className: "qv-txt" });
				const spans = this.colouring && !view.hex ? this.colouring.spans(row.start, row.end) : null;
				if (spans && spans.length > 0) {
					const shown = match && match[0] < row.end && match[1] > row.start ? match : null;
					for (const piece of pieces(row.parts, row.starts, spans, shown)) {
						if (piece.marked) text.append(make("span", { className: "qv-mark", text: piece.text }));
						else if (piece.kind === 0) text.append(piece.text);
						else text.append(make("span", { className: "syn-" + kindName(piece.kind), text: piece.text }));
					}
				} else if (match && match[0] < row.end && match[1] > row.start) {
					let before = "", inside = "", after = "";
					row.parts.forEach((part, at) => {
						const offset = row.starts[at]!;
						if (offset < match[0]) before += part;
						else if (offset < match[1]) inside += part;
						else after += part;
					});
					text.append(before, make("span", { className: "qv-mark", text: inside }), after);
				} else text.textContent = row.parts.join("");
				line.appendChild(text);
				rows.push(line);
			});
			this.lines.dataset.line = (frame.exact ? "" : "~") + frame.first;
			this.lines.dataset.offset = String(view.top);
		}
		this.lines.replaceChildren(...rows);
		if (this.revealMark) {
			this.revealMark = false;
			this.showMark();
		}
		// the bar: where the view is, how much of the file shows
		const size = Math.max(view.size, 1);
		const track = this.bar.clientHeight;
		const height = Math.max(16, ((frame.bottom - view.top) / size) * track);
		this.thumb.style.height = `${height}px`;
		this.thumb.style.top = `${Math.min(track - height, (view.top / size) * track)}px`;
		this.status();
		// the lines are counted as far as the view goes, in the background
		if (!view.hex && !view.index.done(view.size) && view.index.scanned < frame.bottom) {
			view.count({ offset: frame.bottom }).catch(() => {});
		}
	}

	/**
	 * showMark scrolls the cut lines sideways to show the match's start
	 * when it is out of sight, a third of the way in, as goframework's
	 * Viewers' reveal moves their view's left column.
	 */
	private showMark(): void {
		const mark = this.lines.querySelector<HTMLElement>(".qv-mark");
		if (!mark || !this.lines.classList.contains("cut")) return;
		const box = this.lines.getBoundingClientRect();
		const at = mark.getBoundingClientRect().left - box.left + this.lines.scrollLeft;
		const left = this.lines.scrollLeft;
		const width = this.lines.clientWidth;
		if (at < left || at >= left + width) this.lines.scrollLeft = Math.max(at - width / 3, 0);
	}

	/** status says where the view is, what runs, the last message, the mode. */
	private status(): void {
		const view = this.view;
		const frame = this.frame;
		if (view.hex) {
			const digits = hexDigits(view.size);
			this.where.textContent = `0x${hexOffset(view.top, digits)} of 0x${hexOffset(view.size, digits)}`;
		} else if (frame?.kind === "text") {
			const done = view.index.done(view.size);
			const count = view.countState();
			let where = `line ${frame.exact ? "" : "~"}${formatCount(frame.first)}`;
			const total = done ? view.index.total(view.size) : view.index.estimate(view.size);
			if (total > 0) where += ` of ${done ? "" : "~"}${formatCount(total)}`;
			if (count.running) where += ` (counting ${Math.floor(count.done * 100)}%)`;
			this.where.textContent = where;
		}
		const busy = this.busy;
		this.busyText.textContent = busy ? `${busy.text} ${Math.floor(busy.progress * 100)}%` : "";
		this.stop.hidden = !busy;
		this.messageText.textContent = this.message;
		const percent = view.size ? Math.floor((Math.min(frame?.bottom ?? 0, view.size) / view.size) * 100) : 100;
		this.mode.textContent = statusMode(percent, view.hex ? "hex" : view.wrap ? "wrap" : "cut", this.language, this.coloured, this.formatted);
	}

	/** countMoved repaints a while after the count moved (the line numbers and the status). */
	private countMoved(): void {
		if (this.countTimer || this.closed) return;
		this.countTimer = window.setTimeout(() => {
			this.countTimer = 0;
			this.paint();
		}, 100);
	}

	// --- the mouse: the wheel, the bar ---

	private wheel(event: WheelEvent): void {
		const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey;
		if (sideways) return; // the cut lines scroll sideways as the browser does
		event.preventDefault();
		const rows = event.deltaMode === 1 ? event.deltaY : event.deltaMode === 2 ? event.deltaY * this.view.rows : event.deltaY / rowHeight;
		this.wheelLeft += rows;
		const whole = Math.trunc(this.wheelLeft);
		if (whole === 0) return;
		this.wheelLeft -= whole;
		this.wheelRows += whole;
		if (this.wheelQueued) return;
		this.wheelQueued = true;
		void this.run(async () => {
			this.wheelQueued = false;
			const rows = this.wheelRows;
			this.wheelRows = 0;
			await this.view.scroll(rows);
		});
	}

	private barDown(event: PointerEvent): void {
		event.preventDefault();
		this.bar.setPointerCapture(event.pointerId);
		const go = (y: number) => {
			const box = this.bar.getBoundingClientRect();
			const percent = Math.max(0, Math.min(100, ((y - box.top) / Math.max(box.height - 1, 1)) * 100));
			const queued = this.barPercent !== null;
			this.barPercent = percent;
			if (queued) return;
			void this.run(async () => {
				const at = this.barPercent ?? percent;
				this.barPercent = null;
				await this.view.goToPercent(at);
			});
		};
		go(event.clientY);
		const move = (moved: PointerEvent) => go(moved.clientY);
		const up = () => {
			this.bar.removeEventListener("pointermove", move);
			this.bar.removeEventListener("pointerup", up);
			this.bar.removeEventListener("pointercancel", up);
		};
		this.bar.addEventListener("pointermove", move);
		this.bar.addEventListener("pointerup", up);
		this.bar.addEventListener("pointercancel", up);
	}

	// --- the menu's commands ---

	/** stopBusy stops the search or the count that runs. */
	stopBusy(message = ""): void {
		if (!this.busy) return;
		this.busy.control.abort();
		this.busy = null;
		this.message = message;
		this.status();
	}

	/** start starts a long job (a search, a count of lines), stopping the one that ran. */
	private start(text: string): { text: string; progress: number; control: AbortController } {
		this.busy?.control.abort();
		const busy = { text, progress: 0, control: new AbortController() };
		this.busy = busy;
		this.message = "";
		this.status();
		return busy;
	}

	/**
	 * find looks for a search, from where goframework's Viewers start one
	 * (FileView.searchFrom: the view's top forward, its bottom backward;
	 * next and previous from the match shown), and shows what it finds
	 * where they show it (FileView.reveal: a third of the way down unless
	 * it shows already). next keeps the search asked for last, as theirs
	 * do: previous goes the other way without turning it.
	 */
	async find(search: Search, next: boolean): Promise<void> {
		const view = this.view;
		const busy = this.start(`searching "${search.text}"`);
		if (!next) this.search = search;
		const from = view.searchFrom(search.backward, next);
		try {
			const hit = await view.find(search, from, busy.control.signal, (done) => {
				busy.progress = done;
				if (this.busy === busy) this.status();
			});
			if (this.busy !== busy) return;
			this.busy = null;
			if (!hit) {
				this.message = "Not found: " + search.text;
				this.status();
				return;
			}
			await this.run(async () => {
				view.match = hit;
				await view.reveal(hit[0]);
				this.revealMark = true;
			});
		} catch (error) {
			if (this.busy === busy) this.busy = null;
			if (error instanceof Stopped || busy.control.signal.aborted) {
				this.status();
				return;
			}
			if (error instanceof SyntaxError) {
				this.status();
				void failed("search", error);
				return;
			}
			this.message = messageOf(error);
			this.status();
		}
	}

	/** goToLine goes to a line, counting the lines to it in the background (Stop stops it). */
	async goToLine(line: number): Promise<void> {
		const busy = this.start(`counting lines to ${formatCount(line)}`);
		try {
			await this.view.count({ lines: line - 1 }, busy.control.signal);
			if (this.busy !== busy) return;
			this.busy = null;
			await this.run(() => this.view.goToLine(line));
		} catch (error) {
			if (this.busy === busy) this.busy = null;
			if (!(error instanceof Stopped)) this.message = messageOf(error);
			this.status();
		}
	}

	goToOffset(offset: number): Promise<void> {
		return this.run(() => this.view.goToOffset(offset));
	}

	goToPercent(percent: number): Promise<void> {
		return this.run(() => this.view.goToPercent(percent));
	}

	setWrap(on: boolean): Promise<void> {
		this.prefs.wrap = on;
		return this.run(() => this.view.setWrap(on));
	}

	setHex(on: boolean): Promise<void> {
		return this.run(() => this.view.setHex(on)).then(() => this.onHex());
	}

	/** scrollBy scrolls the view by rows (the focused viewer's arrows and pages). */
	scrollBy(rows: number): Promise<void> {
		return this.run(() => this.view.scroll(rows));
	}

	/** page is how many rows a page key scrolls. */
	get pageRows(): number {
		return Math.max(1, this.view.rows - 1);
	}

	setNumbers(on: boolean): void {
		this.prefs.numbers = on;
		this.view.numbers = on;
		this.measure();
	}
}

/** Layout is a text laid out for reading, paged in the viewer's one view once ready: its view's ID; control ends it. */
interface Layout {
	control: AbortController;
	id?: string;
	ready: boolean;
}

/** Entry is what a pane's viewer shows: the place, its load's control, its text view, commanderd's view of it, a layout for reading. */
interface Entry {
	place: Place;
	control: AbortController;
	text?: TextView;
	view?: ViewUpdate;
	viewControl?: AbortController;
	layout?: Layout;
	/** raw reads the file's own bytes (what F goes back to); meta is the header's words for it. */
	raw?: { read: (offset: number, limit: number, signal?: AbortSignal) => Promise<Uint8Array>; size: number };
	meta?: string;
}

/** initViewer sets openViewer, closeViewer and cursorMoved (the open viewer follows the other pane's cursor). */
export function initViewer(app: App): void {
	/** shown is what each pane's viewer shows; its load is aborted when another replaces it; text its text view. */
	const shown = new Map<string, Entry>();
	const prefs = new Map<string, Prefs>(panes.map((pane) => [pane, { wrap: true, numbers: false, colours: false }]));
	/** answers are the search dialog's last answers, as the terminal UI's form keeps them. */
	let answers: ViewerSearchAnswer | null = null;

	const menuButton = (pane: string) => byId<HTMLButtonElement>(`qv-menu-${pane}`);
	const coloursButton = (pane: string) => byId<HTMLButtonElement>(`qv-colours-${pane}`);
	const formatButton = (pane: string) => byId<HTMLButtonElement>(`qv-format-${pane}`);

	/** current is the text view a pane's viewer shows: the layout for reading over the file's own. */
	const current = (entry: Entry | undefined): TextView | undefined => entry?.text;

	/** tools sets the header's toggles: shown with a text, dimmed without a language (a layout), lit while on. */
	const tools = (pane: string) => {
		const entry = shown.get(pane);
		const text = current(entry);
		const raw = entry?.text;
		const colours = coloursButton(pane);
		const format = formatButton(pane);
		colours.hidden = format.hidden = !text;
		if (!text || !raw) return;
		const language = entry.view?.language ?? "";
		colours.disabled = !language || text.view.hex;
		colours.classList.toggle("active", text.coloured);
		colours.setAttribute("aria-pressed", String(text.coloured));
		colours.title = language ? `Syntax colours: ${language} (S, viewer focused)` : "Syntax colours (S, viewer focused)";
		format.disabled = !entry.view?.formats || raw.view.hex;
		format.classList.toggle("active", !!entry.layout);
		format.setAttribute("aria-pressed", String(!!entry.layout));
	};

	/** colour colours the text shown by its view's language, or not. */
	const colour = (pane: string, on: boolean) => {
		const entry = shown.get(pane);
		const text = current(entry);
		if (!entry || !text) return;
		const id = entry.layout?.id ?? entry.view?.id;
		if (on && id && entry.view?.language) {
			const control = entry.control;
			text.setColouring(new Colouring(
				(offset, limit, signal) => app.api.files.Colours({ view: id, offset, limit }, { signal: AbortSignal.any([signal, control.signal]) }),
				text.view.size, () => text.paint()));
		} else {
			text.setColouring(null);
		}
		tools(pane);
	};

	/**
	 * openView holds the shown text as a view of commanderd's, by language
	 * ("" found by commanderd), the one before dropped: its first update
	 * tells the language, which colours the text when the colours are on.
	 */
	const openView = (pane: string, entry: Entry, language: string) => {
		entry.viewControl?.abort();
		const control = new AbortController();
		entry.viewControl = control;
		const signal = AbortSignal.any([control.signal, entry.control.signal]);
		void (async () => {
			try {
				const stream = await app.api.files.View({ place: entry.place, language }, { signal });
				for await (const update of stream) {
					if (signal.aborted || shown.get(pane) !== entry) return;
					if (!update.ready) continue;
					entry.view = update;
					if (entry.text) entry.text.language = update.language ?? "";
					colour(pane, prefs.get(pane)!.colours && !!update.language);
				}
			} catch (error) {
				if (signal.aborted || shown.get(pane) !== entry) return;
				entry.text?.say("View: " + messageOf(error));
			}
		})();
	};

	/** format lays the file out for reading in a view of its own (a temporary file of commanderd's), or goes back to the file's own. */
	const format = (pane: string, on: boolean) => {
		const entry = shown.get(pane);
		const text = entry?.text;
		if (!entry || !text || !entry.raw) return;
		const meta = byId(`qv-meta-${pane}`);
		if (!on) {
			// back to the file as it is, in the same view
			const layout = entry.layout;
			entry.layout = undefined;
			layout?.control.abort();
			text.busyWith(null);
			meta.textContent = entry.meta ?? "";
			if (layout?.ready) {
				text.formatted = false;
				void text.setSource(entry.raw.read, entry.raw.size).then(() => colour(pane, prefs.get(pane)!.colours));
			}
			tools(pane);
			return;
		}
		if (entry.layout || !entry.view?.formats) return;
		const control = new AbortController();
		const layout: Layout = { control, ready: false };
		entry.layout = layout;
		const signal = AbortSignal.any([control.signal, entry.control.signal]);
		const live = () => !signal.aborted && entry.layout === layout && shown.get(pane) === entry;
		const progress = (done: number) => {
			meta.textContent = `formatting ${Math.floor(done * 100)}%`;
			text.busyWith(`formatting ${Math.floor(done * 100)}%`, done);
		};
		text.busyWith("formatting 0%", 0, () => {
			if (entry.layout !== layout) return;
			format(pane, false);
			text.say("Format stopped");
		});
		progress(0);
		tools(pane);
		void (async () => {
			try {
				const stream = await app.api.files.View({ place: entry.place, language: entry.view?.language ?? "", format: true }, { signal });
				for await (const update of stream) {
					if (!live()) return;
					if (!update.ready) {
						progress(update.total ? (update.done ?? 0) / update.total : 0);
						continue;
					}
					text.busyWith(null);
					meta.textContent = entry.meta ?? "";
					const id = update.id;
					const read = async (offset: number, limit: number, more?: AbortSignal): Promise<Uint8Array> => {
						const both = more ? AbortSignal.any([more, signal]) : signal;
						const bytes = await app.api.files.Read({ place: entry.place, view: id, offset, limit }, { signal: both });
						return bytes.readAll();
					};
					// the layout paged in this same view, in place of the file's bytes
					layout.id = id;
					layout.ready = true;
					text.formatted = true;
					await text.setSource(read, update.size ?? 0);
					colour(pane, prefs.get(pane)!.colours);
				}
			} catch (error) {
				if (!live()) return;
				entry.layout = undefined;
				text.busyWith(null);
				meta.textContent = entry.meta ?? "";
				text.say("Format: " + messageOf(error));
				tools(pane);
			}
		})();
	};

	const close = (pane: string) => {
		const entry = shown.get(pane);
		entry?.control.abort();
		entry?.text?.close();
		shown.delete(pane);
		const root = document.getElementById(`quick-viewer-${pane}`);
		if (root) root.hidden = true;
		const menu = document.getElementById(`qv-menu-${pane}`);
		if (menu) menu.hidden = true;
		for (const tool of [`qv-colours-${pane}`, `qv-format-${pane}`]) {
			const button = document.getElementById(tool);
			if (button) button.hidden = true;
		}
		const body = document.getElementById(`qv-body-${pane}`);
		if (body) {
			for (const media of Array.from(body.querySelectorAll<HTMLImageElement | HTMLEmbedElement>("img, embed"))) media.src = "";
			body.replaceChildren();
			body.classList.remove(...kinds);
		}
	};

	const display = (place: Place): string => displayOf(app.workspace.state, place);

	const show = async (pane: string, place: Place) => {
		close(pane);
		const control = new AbortController();
		const entry: Entry = { place, control };
		shown.set(pane, entry);
		const live = () => !control.signal.aborted && shown.get(pane)?.control === control;
		const root = byId(`quick-viewer-${pane}`);
		const title = byId(`qv-title-${pane}`);
		const meta = byId(`qv-meta-${pane}`);
		const body = byId(`qv-body-${pane}`);
		title.textContent = display(place);
		title.title = title.textContent;
		meta.textContent = "loading…";
		root.hidden = false;
		const name = base(place);
		const kind = kindOf(name);
		const size = async (): Promise<number | null> => {
			try {
				return (await app.api.files.Stat(place, { signal: control.signal })).size ?? 0;
			} catch {
				return null;
			}
		};

		if (kind === "image") {
			body.classList.add("qv-image");
			const image = make("img");
			image.alt = name;
			image.onload = () => {
				if (live()) meta.textContent = `${image.naturalWidth}×${image.naturalHeight}`;
			};
			image.onerror = () => {
				if (live()) meta.textContent = "load failed";
			};
			image.src = filesURL(place);
			body.appendChild(image);
			return;
		}
		if (kind === "pdf") {
			body.classList.add("qv-pdf");
			const embed = make("embed");
			embed.type = "application/pdf";
			embed.src = filesURL(place);
			body.appendChild(embed);
			meta.textContent = "PDF";
			return;
		}
		if (kind === "markdown") {
			body.classList.add("qv-md");
			try {
				const [html, bytes] = await Promise.all([app.api.files.Markdown(place, { signal: control.signal }), size()]);
				if (!live()) return;
				const inner = make("div", { className: "qv-md-inner" });
				inner.innerHTML = html; // the daemon's HTML, sanitized there
				for (const link of Array.from(inner.querySelectorAll("a[href]"))) {
					link.setAttribute("target", "_blank");
					link.setAttribute("rel", "noopener noreferrer");
				}
				body.appendChild(inner);
				meta.textContent = bytes === null ? "" : humanSize(bytes);
			} catch (error) {
				if (!live()) return;
				body.classList.add("binary");
				body.textContent = "Markdown: " + messageOf(error);
				meta.textContent = "";
			}
			return;
		}

		// text, or bytes: read a page at a time
		const readAt = async (offset: number, limit: number, signal?: AbortSignal): Promise<Uint8Array> => {
			const both = signal ? AbortSignal.any([signal, control.signal]) : control.signal;
			const stream = await app.api.files.Read({ place, offset, limit }, { signal: both });
			return stream.readAll();
		};
		let read = readAt;
		try {
			const total = await size();
			if (!live()) return;
			if (total === null) throw new Error("the file cannot be read");
			// an archive's file is read only in order: the daemon reads it from its start to an
			// offset, so one up to wholeLimit is read once, whole, and its pages are cut from that
			if (place.archive && total <= wholeLimit) {
				let whole: Promise<Uint8Array> | null = null;
				read = async (offset, limit) => (await (whole ??= readAt(0, Math.max(total, 1)))).slice(offset, offset + limit);
			}
			const head = total > 0 ? await read(0, Math.min(total, 8192)) : new Uint8Array(0);
			if (!live()) return;
			const binary = looksBinary(head);
			body.classList.add("qv-text");
			meta.textContent = humanSize(total);
			if (binary) describe(place, body, live);
			const text = new TextView(body, read, total, prefs.get(pane)!, binary);
			entry.text = text;
			entry.raw = { read, size: total };
			entry.meta = meta.textContent ?? "";
			text.onHex = () => tools(pane);
			menuButton(pane).hidden = false;
			tools(pane);
			if (!binary) openView(pane, entry, "");
		} catch (error) {
			if (!live()) return;
			body.classList.remove("qv-text");
			body.classList.add("binary");
			body.textContent = "Read: " + messageOf(error);
			meta.textContent = "";
		}
	};

	/** describe shows what file(1) would say of a file that is not text, above its bytes. */
	const describe = (place: Place, body: HTMLElement, live: () => boolean) => {
		const summary = make("div", { className: "qv-info-summary", text: "inspecting…" });
		const details = make("pre", { className: "qv-info-details" });
		body.appendChild(make("div", { className: "qv-info-head" }, summary, details));
		app.api.files.Inspect(place).then((inspection) => {
			if (!live()) return;
			summary.textContent = inspection.summary || "binary file";
			details.textContent = (inspection.details ?? []).join("\n");
		}).catch((error: unknown) => {
			if (!live()) return;
			summary.textContent = "binary file";
			details.textContent = "Inspect: " + messageOf(error);
		});
	};

	/** goTo asks where to go; do goes there, false for words it does not read. */
	const goTo = async (id: "input.goToLine" | "input.goToOffset" | "input.goToPercent", what: string, go: (answer: string) => boolean) => {
		const answer = await inputFor(id);
		if (answer === null) return;
		if (!go(answer)) void failed(what, new Error("not understood: " + answer));
	};

	/** menu is the viewer's ☰: the terminal UI's rows, uitable.ts's viewer menu. */
	const menu = (pane: string) => {
		const entry = shown.get(pane);
		const text = current(entry);
		if (!entry || !text) return;
		const view = text.view;
		const search = (backward: boolean) => async () => {
			const answer = await viewerSearch(backward, answers);
			if (!answer) return;
			answers = answer;
			await text.find({ ...answer, backward }, false);
		};
		const again = (reverse: boolean) => () => {
			if (text.search) void text.find({ ...text.search, backward: text.search.backward !== reverse }, true);
		};
		const items = menuItems<"viewer", MenuItem>("viewer", {
			search: { run: () => void search(false)() },
			searchBackward: { run: () => void search(true)() },
			next: { disabled: !text.search, run: again(false) },
			previous: { disabled: !text.search, run: again(true) },
			wrap: { lit: view.wrap, run: () => void text.setWrap(!view.wrap) },
			hex: {
				lit: view.hex,
				run: () => {
					// hex shows the file's own bytes: a layout for reading goes first
					if (entry.layout) format(pane, false);
					const raw = entry.text!;
					void raw.setHex(!raw.view.hex);
				},
			},
			numbers: { lit: view.numbers, run: () => text.setNumbers(!view.numbers) },
			language: {
				disabled: view.hex || !entry.view,
				children: ["plain", ...(entry.view?.languages ?? [])].map((name): MenuItem => ({
					id: "viewerLanguage.entry", label: name, lit: (entry.view?.language || "plain") === name,
					run: () => {
						// another language: the text coloured by it (plain: not), a layout for reading gone
						if (entry.layout) format(pane, false);
						prefs.get(pane)!.colours = name !== "plain";
						openView(pane, entry, name);
					},
				})),
			},
			line: {
				run: () => void goTo("input.goToLine", "Go to line", (answer) => {
					const line = parseLine(answer);
					if (!(line >= 1)) return false;
					void text.goToLine(line);
					return true;
				}),
			},
			offset: {
				run: () => void goTo("input.goToOffset", "Go to offset", (answer) => {
					const offset = parseOffset(answer);
					if (Number.isNaN(offset)) return false;
					void text.goToOffset(offset);
					return true;
				}),
			},
			percent: {
				run: () => void goTo("input.goToPercent", "Go to percent", (answer) => {
					const percent = parsePercent(answer);
					if (Number.isNaN(percent)) return false;
					void text.goToPercent(percent);
					return true;
				}),
			},
		}, separator);
		showMenuBelow(menuButton(pane), items);
	};

	app.hooks.openViewer = (pane, place) => {
		const target = other(pane);
		const current = shown.get(target);
		// Ctrl+Q again on the file shown closes the viewer, as the old UI's toggle
		if (current && same(current.place, place)) {
			close(target);
			return;
		}
		void show(target, place);
	};

	app.hooks.cursorMoved = (pane, place) => {
		const target = other(pane);
		const current = shown.get(target);
		if (!place || !current || same(current.place, place)) return;
		// folders keep what is shown, as the old UI's viewer did
		app.api.files.Stat(place).then((entry) => {
			const kind = entry.kind === "link" ? entry.targetKind : entry.kind;
			if (kind === "folder" || shown.get(target) !== current) return;
			void show(target, place);
		}).catch(() => {});
	};

	app.hooks.closeViewer = (pane) => {
		if (!shown.has(pane)) return false;
		close(pane);
		return true;
	};

	app.hooks.focusViewer = (pane) => {
		const root = document.getElementById(`quick-viewer-${pane}`);
		if (!shown.has(pane) || !root || root.hidden) return false;
		byId(`qv-body-${pane}`).focus();
		return true;
	};

	app.hooks.viewerKey = (event, chord, target) => {
		const pane = target.closest<HTMLElement>(".quick-viewer")?.id.replace("quick-viewer-", "") ?? "";
		const entry = shown.get(pane);
		if (!entry) return false;
		const text = current(entry);
		const back = () => {
			(document.activeElement as HTMLElement | null)?.blur?.();
			app.hooks.focusPane?.(other(pane));
		};
		const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
		// a header button with the focus keeps its Space and Enter
		if (!target.classList.contains("qv-body") && (chord === "Space" || chord === "Enter")) return false;
		switch (chord) {
			case "Escape":
			case "Tab":
				if (menuOpen()) return false;
				back();
				return true;
			case "ArrowUp": void text?.scrollBy(-1); return !!text;
			case "ArrowDown": void text?.scrollBy(1); return !!text;
			case "PageUp": void text?.scrollBy(-(text?.pageRows ?? 1)); return !!text;
			case "PageDown":
			case "Space": void text?.scrollBy(text?.pageRows ?? 1); return !!text;
			case "Home": void text?.goToOffset(0); return !!text;
			case "End": void text?.goToPercent(100); return !!text;
		}
		if (!plain || event.key.length !== 1) return false;
		const key = event.key.toLowerCase();
		if (key === "f") {
			const why = !entry.text ? "F: only a text has a layout for reading"
				: entry.text.view.hex ? "F: hex shows the file's own bytes"
					: !entry.view?.formats ? "F: no layout for reading for this file (JSON and XML have one)" : "";
			if (why) text?.say(why);
			else format(pane, !entry.layout);
		} else if (key === "s") {
			const why = !text ? "S: only a text is coloured"
				: text.view.hex ? "S: hex shows the file's own bytes"
					: !entry.view?.language ? "S: no language to colour by (choose one in the ☰'s language)" : "";
			if (why) text?.say(why);
			else {
				const on = !text!.coloured;
				prefs.get(pane)!.colours = on;
				colour(pane, on);
			}
		}
		// every other letter is the viewer's, never the pane's type-to-search
		return true;
	};

	for (const pane of panes) {
		// the header's buttons leave the keyboard where it was (a pane, or the viewer), as the desktop's
		for (const id of [`qv-colours-${pane}`, `qv-format-${pane}`, `qv-menu-${pane}`, `qv-close-${pane}`]) {
			document.getElementById(id)?.addEventListener("mousedown", (event) => event.preventDefault());
		}
		document.getElementById(`qv-close-${pane}`)?.addEventListener("click", () => close(pane));
		document.getElementById(`qv-colours-${pane}`)?.addEventListener("click", () => {
			const text = current(shown.get(pane));
			if (!text) return;
			const on = !text.coloured;
			prefs.get(pane)!.colours = on;
			colour(pane, on);
		});
		document.getElementById(`qv-format-${pane}`)?.addEventListener("click", () => format(pane, !shown.get(pane)?.layout));
		document.getElementById(`qv-menu-${pane}`)?.addEventListener("click", (event) => {
			event.stopPropagation();
			hideMenu();
			menu(pane);
		});
	}
}
