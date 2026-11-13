// A small client of the Chrome DevTools Protocol over a page's WebSocket:
// commands, page JavaScript, keys and mouse as the browser's input. The web
// driver drives commander-wui's page in a headless chromium with it.

import { spawn, type ChildProcess } from "node:child_process";

export class CDP {
	private next = 0;
	private pending = new Map<number, { done: (value: Record<string, unknown>) => void; fail: (error: Error) => void }>();
	private listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();
	/** problems are the page's uncaught exceptions and console errors since the last take. */
	problems: string[] = [];

	private socket: WebSocket;

	private constructor(socket: WebSocket) {
		this.socket = socket;
		socket.addEventListener("message", (event) => {
			const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown; method?: string; params?: Record<string, unknown> };
			if (message.id !== undefined) {
				const waiting = this.pending.get(message.id);
				this.pending.delete(message.id);
				if (message.error) waiting?.fail(new Error(JSON.stringify(message.error)));
				else waiting?.done(message.result ?? {});
				return;
			}
			if (message.method === "Runtime.exceptionThrown") {
				const details = message.params?.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
				this.problems.push("exception: " + (details?.exception?.description ?? details?.text ?? "").split("\n")[0]);
			}
			if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
				const args = (message.params.args as { value?: unknown; description?: string }[]) ?? [];
				this.problems.push("console: " + args.map((arg) => arg.value ?? arg.description).join(" "));
			}
			for (const listener of this.listeners.get(message.method ?? "") ?? []) listener(message.params ?? {});
		});
	}

	/** attach connects to the first page of a browser listening for DevTools on port. */
	static async attach(port: number): Promise<CDP> {
		const end = Date.now() + 15000;
		for (;;) {
			try {
				const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
				const page = targets.find((target) => target.type === "page");
				if (page) {
					const socket = new WebSocket(page.webSocketDebuggerUrl);
					await new Promise((done, fail) => {
						socket.addEventListener("open", done, { once: true });
						socket.addEventListener("error", fail, { once: true });
					});
					const cdp = new CDP(socket);
					await cdp.send("Runtime.enable");
					await cdp.send("Page.enable");
					return cdp;
				}
			} catch {
				// not up yet
			}
			if (Date.now() > end) throw new Error(`no browser page on DevTools port ${port}`);
			await sleep(100);
		}
	}

	send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
		const id = ++this.next;
		return new Promise((done, fail) => {
			this.pending.set(id, { done, fail });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	on(method: string, listener: (params: Record<string, unknown>) => void): void {
		this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
	}

	off(method: string, listener: (params: Record<string, unknown>) => void): void {
		this.listeners.set(method, (this.listeners.get(method) ?? []).filter((one) => one !== listener));
	}

	/** evaluate runs an expression in the page (promises awaited) and returns its value. */
	async evaluate<T = unknown>(expression: string): Promise<T> {
		const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
		if (result.exceptionDetails) throw new Error("page: " + JSON.stringify(result.exceptionDetails).slice(0, 300));
		return (result.result as { value: T }).value;
	}

	/** navigate opens a URL and waits for its load. */
	async navigate(url: string): Promise<void> {
		const loaded = new Promise<void>((done) => {
			const once = () => done();
			this.on("Page.loadEventFired", once);
		});
		await this.send("Page.navigate", { url });
		await Promise.race([loaded, sleep(10000)]);
	}

	/** press sends a chord as keytable.ts writes them ("Ctrl+Shift+F", "F5", "Enter", "B", "."). */
	async press(chord: string): Promise<void> {
		const parts = chord === "+" ? ["+"] : chord.split("+");
		let key = parts.pop()!;
		const bits: Record<string, number> = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };
		const modifiers = parts.reduce((sum, part) => sum | (bits[part] ?? 0), 0);
		const named: Record<string, [string, number, string?]> = {
			Enter: ["Enter", 13, "\r"], Tab: ["Tab", 9], Escape: ["Escape", 27], Backspace: ["Backspace", 8], Delete: ["Delete", 46], Insert: ["Insert", 45],
			Space: ["Space", 32, " "], ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40],
			Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34],
			".": ["Period", 190, "."], ",": ["Comma", 188, ","], "/": ["Slash", 191, "/"], "-": ["Minus", 189, "-"], "=": ["Equal", 187, "="],
		};
		let code: string;
		let keyCode: number;
		let text: string | undefined;
		if (/^F\d{1,2}$/.test(key)) {
			code = key;
			keyCode = 111 + Number(key.slice(1));
		} else if (/^[a-zA-Z]$/.test(key)) {
			code = "Key" + key.toUpperCase();
			keyCode = key.toUpperCase().charCodeAt(0);
			key = parts.includes("Shift") ? key.toUpperCase() : key.toLowerCase();
			if (!(modifiers & (1 | 2 | 4))) text = key;
		} else if (/^\d$/.test(key)) {
			code = "Digit" + key;
			keyCode = key.charCodeAt(0);
			if (!(modifiers & (1 | 2 | 4))) text = key;
		} else if (named[key]) {
			[code, keyCode, text] = named[key]!;
			if (key === "Space") key = " ";
			if (modifiers & (1 | 2 | 4)) text = undefined;
		} else throw new Error(`press: no key ${chord}`);
		const down: Record<string, unknown> = { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers };
		if (text) down.text = text;
		await this.send("Input.dispatchKeyEvent", down);
		await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
	}

	/** type sends text as typed keys, one character at a time ("\n" as Enter), pause milliseconds apart. */
	async type(text: string, pause = 0): Promise<void> {
		for (const char of text) {
			if (pause) await sleep(pause);
			if (char === "\n" || char === "\r") {
				await this.press("Enter");
				continue;
			}
			await this.send("Input.dispatchKeyEvent", { type: "keyDown", key: char, text: char, unmodifiedText: char });
			await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: char });
		}
	}

	/** click presses and releases a mouse button at (x, y). */
	async click(x: number, y: number, button: "left" | "right" = "left", count = 1): Promise<void> {
		await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
		for (let at = 1; at <= count; at++) {
			await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: at });
			await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: at });
		}
	}

	/**
	 * drag drags with the left button from one point to another, as a person does: pressed, moved there in a few
	 * steps, let go. A drag the page starts (HTML5 drag and drop: dragstart) goes on as the browser's own drag
	 * would, its data carried to the drop point: the browser hands it over (Input.setInterceptDrags) and the
	 * driver plays the drag's events there (dragEnter, dragOver, drop).
	 */
	async drag(from: [number, number], to: [number, number]): Promise<void> {
		await this.send("Input.setInterceptDrags", { enabled: true });
		let data: Record<string, unknown> | null = null;
		const intercepted = (params: Record<string, unknown>) => {
			data = (params.data as Record<string, unknown>) ?? null;
		};
		this.on("Input.dragIntercepted", intercepted);
		try {
			const [x0, y0] = from;
			const [x1, y1] = to;
			await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0, button: "none" });
			await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y: y0, button: "left", buttons: 1, clickCount: 1 });
			const steps = 8;
			for (let i = 1; i <= steps && !data; i++) {
				await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, button: "left", buttons: 1 });
				await sleep(20);
			}
			for (let wait = 0; wait < 20 && !data; wait++) await sleep(25);
			if (!data) {
				await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y: y1, button: "left", buttons: 0, clickCount: 1 });
				throw new Error("drag: the page started no drag");
			}
			for (const type of ["dragEnter", "dragOver", "drop"]) {
				await this.send("Input.dispatchDragEvent", { type, x: x1, y: y1, data, modifiers: 0 });
				await sleep(20);
			}
			await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y: y1, button: "left", buttons: 0, clickCount: 1 });
		} finally {
			this.off("Input.dragIntercepted", intercepted);
			await this.send("Input.setInterceptDrags", { enabled: false });
		}
	}

	/** take returns the problems seen and forgets them. */
	take(): string[] {
		const taken = this.problems;
		this.problems = [];
		return taken;
	}

	close(): void {
		this.socket.close();
	}
}

export function sleep(ms: number): Promise<void> {
	return new Promise((done) => setTimeout(done, ms));
}

/** chromium starts a headless chromium for DevTools on port, its profile in folder. */
export function chromium(port: number, folder: string, size = "1400,900"): ChildProcess {
	const binary = process.env.CHROMIUM ?? "chromium";
	return spawn(binary, [
		"--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
		"--disable-extensions", "--disable-background-networking", "--disable-sync", "--mute-audio",
		`--window-size=${size}`, `--user-data-dir=${folder}`, `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
		"about:blank",
	], { stdio: ["ignore", "ignore", "ignore"], detached: false });
}
