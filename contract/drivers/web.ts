// The web's scenario driver: it builds and starts commander-wui's server
// against the session's daemon, starts a headless chromium, and plays each
// scenario on the page (keys and mouse as the browser's input, over the
// DevTools protocol), after the session's reset. It writes the results
// file the runner reads (session.ts's Results). The workspace's state (a tab's
// place, settings, themes) is read from the daemon, as a client of its own.
//
// The runner calls it (runner_test.go's TestContract, ./run); alone, with a
// session ./run -hold started:
//   CONTRACT_SESSION=<work>/session.json CONTRACT_RESULTS=out.json node contract/drivers/web.ts [name…]

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newWorkspace } from "../../web/src/commanderapi.ts";
import { archivePath } from "../../web/src/places.ts";
import { Workspace } from "../../web/src/workspace.ts";
import { CDP, chromium, sleep } from "./cdp.ts";
import { check, idsOf, verbOf, type Scenario, type Step, type UI, type Value } from "../scenario.ts";
import type { Result, Results, Session } from "../session.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
/** goframework's TypeScript client, from the workspace ($GOFRAMEWORK, by default ~/go/src/goframework.io) until it is published, as web/build.sh takes it. */
const { connect } = (await import(join(process.env.GOFRAMEWORK ?? join(process.env.HOME ?? "", "go", "src", "goframework.io"), "app-client-typescript", "src", "index.ts"))) as typeof import("../../../../../goframework.io/app-client-typescript/src/index.ts");
const ui: UI = "web";

interface Contract {
	buttons: { id: string; where: string }[];
	fields: { id: string; where: string }[];
	dialogs: { id: string }[];
	menus: { id: string; items: unknown[]; entries?: string }[];
	list: { rowIcons: { kind: string; icon: string }[]; link: { icon: string } };
}

/** paneParts are the places of a pane's own buttons and fields: they are looked for in the pane (the quick viewer is not one: a pane's file shows in the other pane's). */
const paneParts = new Set(["tabRow", "tab", "pathRow", "toolbar", "filterRow", "searchRow", "list", "overlay"]);

/** Skip ends a step a UI does not take. */
class Skip extends Error {}

/** valueOf is a step's value for the web; a map without the web's skips the step. */
function valueOf(value: Value): string {
	if (typeof value === "string") return value;
	const mine = value[ui];
	if (mine === undefined) throw new Skip("no value for the web");
	return mine;
}

class Driver {
	cdp!: CDP;
	workspace: Workspace | null = null;
	closeConnection: (() => Promise<void>) | null = null;
	session: Session;
	contract: Contract;
	page: string;

	constructor(session: Session, contract: Contract, page: string) {
		this.session = session;
		this.contract = contract;
		this.page = page;
	}

	// --- the page ---

	ev<T = unknown>(expression: string): Promise<T> {
		return this.cdp.evaluate<T>(expression);
	}

	async activePane(): Promise<"left" | "right"> {
		return (await this.ev<string>(`document.querySelector(".pane.active")?.dataset.pane ?? "left"`)) as "left" | "right";
	}

	async paneOf(step: Step): Promise<"left" | "right"> {
		return step.pane ?? (await this.activePane());
	}

	/** scopeOf is the selector of where an ID's element is looked for. */
	scopeOf(id: string, pane: string, kind: "button" | "field"): string {
		const found = (kind === "button" ? this.contract.buttons : this.contract.fields).find((one) => one.id === id);
		if (found && paneParts.has(found.where)) return `.pane[data-pane="${pane}"]`;
		if (found?.where.startsWith("dialog:")) return "dialog[open]";
		if (found?.where.startsWith("menu:")) return "#ctx-menu, #ctx-submenu";
		return "body";
	}

	/** element is JavaScript finding a visible element with a data-ui in a scope (the first). */
	element(id: string, scope: string): string {
		return `(() => {
			for (const root of document.querySelectorAll(${JSON.stringify(scope)})) {
				for (const found of root.querySelectorAll('[data-ui="${id}"]')) {
					if (found.getClientRects().length > 0 && !found.closest("[hidden]")) return found;
				}
			}
			return null;
		})()`;
	}

	async center(expression: string): Promise<[number, number] | null> {
		return this.ev<[number, number] | null>(`(() => {
			const found = ${expression};
			if (!found) return null;
			found.scrollIntoView({ block: "nearest", inline: "nearest" });
			const box = found.getBoundingClientRect();
			return [box.left + Math.min(box.width / 2, 40), box.top + box.height / 2];
		})()`);
	}

	rowExpression(pane: string, name: string): string {
		return `Array.from(document.querySelectorAll('.pane[data-pane="${pane}"] .list .row')).find((row) => {
			const cell = row.querySelector(".cell.name");
			const text = cell?.classList.contains("search-relpath") ? cell.textContent : cell?.childNodes[0]?.textContent;
			return (text ?? "").trim() === ${JSON.stringify(name)};
		}) ?? null`;
	}

	/** shownRows are the names of the rows the list draws now (those in sight); selected: those selected alone. */
	async shownRows(pane: string, selected = false): Promise<string[]> {
		return this.ev<string[]>(`Array.from(document.querySelectorAll('.pane[data-pane="${pane}"] .list .row${selected ? ".multi-selected" : ""}')).map((row) => {
			const cell = row.querySelector(".cell.name");
			const text = cell?.classList.contains("search-relpath") ? cell.textContent : cell?.childNodes[0]?.textContent;
			return (text ?? "").trim();
		})`);
	}

	/** rows are all the list's rows' names, in order: the list scrolled through (it draws only the rows in sight), and back; selected: those selected alone. */
	async rows(pane: string, selected = false): Promise<string[]> {
		const list = `document.querySelector('.pane[data-pane="${pane}"] .list')`;
		const fits = await this.ev<boolean>(`(() => { const list = ${list}; return !list || list.scrollHeight <= list.clientHeight + 1; })()`);
		if (fits) return this.shownRows(pane, selected);
		const back = await this.ev<number>(`${list}.scrollTop`);
		const names: string[] = [];
		for (let top = 0; ; ) {
			await this.ev(`${list}.scrollTop = ${top}`);
			await sleep(40);
			for (const name of await this.shownRows(pane, selected)) if (!names.includes(name)) names.push(name);
			const [now, height, max] = await this.ev<[number, number, number]>(`(() => { const list = ${list}; return [list.scrollTop, list.clientHeight, list.scrollHeight - list.clientHeight]; })()`);
			if (now >= max - 1) break;
			top = now + Math.max(1, Math.floor(height * 0.8));
		}
		await this.ev(`${list}.scrollTop = ${back}`);
		return names;
	}

	/** reveal scrolls the list until the row named so is drawn (the list draws the rows in sight). */
	async reveal(pane: string, name: string): Promise<boolean> {
		for (let tries = 0; tries < 60; tries++) {
			if (await this.ev<boolean>(`!!(${this.rowExpression(pane, name)})`)) return true;
			const moved = await this.ev<boolean>(`(() => {
				const list = document.querySelector('.pane[data-pane="${pane}"] .list');
				if (!list) return false;
				const before = list.scrollTop;
				list.scrollTop = ${tries === 0 ? 0 : "before + list.clientHeight * 0.8"};
				return list.scrollTop !== before || ${tries === 0};
			})()`);
			await sleep(60);
			if (!moved) return !!(await this.ev<boolean>(`!!(${this.rowExpression(pane, name)})`));
		}
		return false;
	}

	async activate(pane: string): Promise<void> {
		if ((await this.activePane()) === pane) return;
		const at = await this.center(`document.getElementById("hdr-${pane}")`);
		if (!at) throw new Error(`no pane ${pane}`);
		await this.cdp.click(at[0], at[1]);
		await this.until(`the ${pane} pane active`, async () => (await this.activePane()) === pane, 3000);
	}

	// --- the workspace, from the daemon ---

	async attachWorkspace(): Promise<void> {
		const token = readFileSync(this.session.token, "utf8").trim(); // the daemon's WebSocket admits its user's programs by it
		const connection = await connect({ url: this.session.daemon, name: "contract-web-driver", version: "0", reconnect: false, token });
		const workspace = new Workspace(newWorkspace(connection));
		workspace.attach();
		this.workspace = workspace;
		this.closeConnection = async () => {
			// the attachment ends quietly (Workspace keeps its AbortController private)
			(workspace as unknown as { attachment: AbortController | null }).attachment?.abort();
			await Promise.race([connection.close(), sleep(2000)]);
		};
		await this.until("the workspace", async () => !!workspace.state, 5000);
	}

	placeText(pane: string): string | null {
		const tab = this.workspace?.activeTab(pane);
		if (!tab || tab.kind !== "folder") return null;
		const text = archivePath(tab.place);
		const home = this.session.home;
		const relative = text === home ? "" : text.startsWith(home + "/") ? text.slice(home.length + 1) : text;
		return normalPlace(relative);
	}

	// --- waiting ---

	async until(what: string, test: () => Promise<boolean>, ms: number, detail?: () => Promise<string>): Promise<void> {
		const end = Date.now() + ms;
		for (;;) {
			if (await test()) return;
			if (Date.now() > end) throw new Error(`${what}${detail ? `: ${await detail()}` : ""}`);
			await sleep(80);
		}
	}

	// --- a step ---

	async step(step: Step): Promise<void> {
		const verb = verbOf(step);
		const timeout = step.timeout ?? 5000;
		const s = step as unknown as Record<string, unknown>;
		const pane = await this.paneOf(step);
		switch (verb) {
			case "go": {
				const path = valueOf(s.go as Value);
				await this.activate(pane);
				await this.cdp.press("Ctrl+G");
				await this.until("the go menu", () => this.ev<boolean>(`!!${this.element("go.cdInto", "#ctx-menu")}`), 3000);
				await this.cdp.press("C");
				await this.until("the input dialog", () => this.ev<boolean>(`!!document.querySelector('dialog[open][data-ui="input"]')`), 3000);
				const target = path === "" ? this.session.home : join(this.session.home, path);
				await this.ev(`(() => { const field = document.querySelector('dialog[open] [data-ui="input.text"]'); field.value = ${JSON.stringify(target)}; field.focus(); })()`);
				await this.cdp.press("Enter");
				await this.until(`the place ${path}`, async () => this.placeText(pane) === normalPlace(path), timeout, async () => `${this.placeText(pane)}`);
				return;
			}
			case "activate":
				return this.activate(s.activate as string);
			case "cursor": {
				const name = valueOf(s.cursor as Value);
				await this.activate(pane);
				await this.until(`a row ${name}`, () => this.reveal(pane, name), timeout, async () => JSON.stringify(await this.rows(pane)));
				const at = await this.center(this.rowExpression(pane, name));
				if (!at) throw new Error(`no row ${name}`);
				await this.cdp.click(at[0] + 20, at[1]);
				await this.until(`the cursor on ${name}`, async () => (await this.cursorName(pane)) === name, timeout);
				return;
			}
			case "press":
				await this.cdp.press(valueOf(s.press as Value));
				await sleep(120);
				return;
			case "type":
				// a fast typist's pace: a terminal's keys go to commander-wui's server on its WebSocket, which
				// writes them to the terminal one call at a time, in order
				await this.cdp.type(valueOf(s.type as Value), 0);
				await sleep(120);
				return;
			case "fill": {
				const id = s.fill as string;
				const text = valueOf(s.text as Value);
				const element = this.element(id, this.scopeOf(id, pane, "field"));
				await this.until(`the field ${id}`, () => this.ev<boolean>(`!!${element}`), timeout);
				await this.ev(`(() => {
					const field = ${element};
					field.focus();
					if (field.type === "checkbox") field.checked = ${JSON.stringify(text)} === "true";
					else field.value = ${JSON.stringify(text)};
					field.dispatchEvent(new Event("input", { bubbles: true }));
					field.dispatchEvent(new Event("change", { bubbles: true }));
				})()`);
				await sleep(120);
				return;
			}
			case "click": {
				const id = s.click as string;
				const element = this.element(id, this.scopeOf(id, pane, "button"));
				await this.until(`the button ${id}`, () => this.ev<boolean>(`!!${element}`), timeout);
				const at = await this.center(element);
				await this.cdp.click(at![0], at![1]);
				await sleep(150);
				return;
			}
			case "pick": {
				const id = s.pick as string;
				const label = s.label === undefined ? null : valueOf(s.label as Value);
				const row = `(Array.from(document.querySelectorAll('#ctx-menu [data-ui="${id}"], #ctx-submenu [data-ui="${id}"]')).find((row) =>
					row.getClientRects().length > 0 && (${JSON.stringify(label)} === null || Array.from(row.children).some((part) => part.tagName === "SPAN" && !part.className && part.textContent.trim() === ${JSON.stringify(label)}))) ?? null)`;
				await this.until(`the menu item ${id}${label ? ` ${label}` : ""}`, () => this.ev<boolean>(`!!${row}`), timeout, () => this.menuText());
				const at = await this.center(row);
				await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at![0], y: at![1], button: "none" });
				await this.cdp.click(at![0], at![1]);
				await sleep(150);
				return;
			}
			case "dragTab": {
				const title = valueOf(s.dragTab as Value);
				const onto = (s.onto as "left" | "right" | undefined) ?? pane;
				const at = s.at as number | undefined;
				const tabs = (side: string) => `Array.from(document.querySelectorAll("#tabs-${side} .tab"))`;
				const tab = `(${tabs(pane)}.find((tab) => tab.querySelector(".label")?.textContent === ${JSON.stringify(title)}) ?? null)`;
				await this.until(`the tab ${title}`, () => this.ev<boolean>(`!!${tab}`), timeout, async () => JSON.stringify(await this.tabTitles(pane)));
				const from = await this.center(tab);
				// before the tab at "at": its left edge; after the last: the last's right edge (the page drops a tab
				// before the first whose middle is right of the point)
				const to = await this.ev<[number, number] | null>(`(() => {
					const tabs = ${tabs(onto)};
					if (tabs.length === 0) return null;
					const before = ${at ?? -1} >= 0 && ${at ?? -1} < tabs.length;
					const one = before ? tabs[${at ?? 0}] : tabs[tabs.length - 1];
					one.scrollIntoView({ block: "nearest", inline: "nearest" });
					const box = one.getBoundingClientRect();
					const edge = Math.min(6, box.width / 4);
					return [before ? box.left + edge : box.right - edge, box.top + box.height / 2];
				})()`);
				if (!from || !to) throw new Error(`no tab strip to drag ${title} onto`);
				await this.cdp.drag(from, to);
				await sleep(150);
				return;
			}
			case "expectPlace": {
				const want = normalPlace(valueOf(s.expectPlace as Value));
				return this.until(`the place ${want}`, async () => this.placeText(pane) === want, timeout, async () => `${this.placeText(pane)}`);
			}
			case "expectRow":
			case "expectNoRow": {
				const name = valueOf(s[verb] as Value);
				const want = verb === "expectRow";
				return this.until(`${want ? "a" : "no"} row ${name}`, async () => (await this.rows(pane)).includes(name) === want, timeout, async () => JSON.stringify(await this.rows(pane)));
			}
			case "expectOrder": {
				const names = s.expectOrder as string[];
				return this.until(`the rows in the order ${names.join(", ")}`, async () => {
					const rows = await this.rows(pane);
					const at = names.map((name) => rows.indexOf(name));
					return at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1]!));
				}, timeout, async () => JSON.stringify(await this.rows(pane)));
			}
			case "expectCursor": {
				const name = valueOf(s.expectCursor as Value);
				return this.until(`the cursor on ${name}`, async () => (await this.cursorName(pane)) === name, timeout, async () => `${await this.cursorName(pane)}`);
			}
			case "expectRowIcon": {
				const name = valueOf(s.expectRowIcon as Value);
				const { icon: kind, target } = s as { icon: string; target?: string };
				const want = this.contract.list.rowIcons.find((one) => one.kind === kind)?.icon;
				const link = this.contract.list.link.icon;
				if (!want) throw new Error(`the contract's rows have no icon ${kind}`);
				// the row's icon cell's sprite icon; its name cell's link mark and the words after it
				const shown = async () => (await this.reveal(pane, name)) ? this.ev<{ icon: string; mark: string; target: string } | null>(`(() => {
					const row = ${this.rowExpression(pane, name)};
					if (!row) return null;
					const cell = row.querySelector(".cell.name");
					return {
						icon: row.querySelector(".cell.icon use")?.getAttribute("href")?.slice(1) ?? "",
						mark: cell?.querySelector("use")?.getAttribute("href")?.slice(1) ?? "",
						target: cell?.querySelector("span")?.textContent ?? "",
					};
				})()`) : null;
				return this.until(`the row ${name} with the icon ${want}${target !== undefined ? ` and the target ${target}` : ""}`, async () => {
					const found = await shown();
					return !!found && found.icon === want && (target === undefined ? found.mark === "" : found.mark === link && found.target === target);
				}, timeout, async () => JSON.stringify(await shown()));
			}
			case "expectSelection": {
				const want = [...(s.expectSelection as string[])].sort();
				return this.until(`the selection ${JSON.stringify(want)}`, async () => JSON.stringify((await this.rows(pane, true)).sort()) === JSON.stringify(want),
					timeout, async () => JSON.stringify(await this.rows(pane, true)));
			}
			case "expectDialog":
			case "expectNoDialog": {
				const id = s[verb] as string;
				const open = () => this.ev<string[]>(`Array.from(document.querySelectorAll("dialog[open]")).map((dialog) => dialog.dataset.ui ?? dialog.id)`);
				const want = verb === "expectDialog";
				return this.until(`${want ? "" : "no "}dialog ${id}`, async () => {
					const shown = await open();
					return want ? shown.includes(id) : id === "*" ? shown.length === 0 : !shown.includes(id);
				}, timeout, async () => JSON.stringify(await open()));
			}
			case "expectMenu":
			case "expectNoMenu": {
				const id = verb === "expectMenu" ? (s.expectMenu as string) : null;
				const shown = () => this.ev<string[]>(`Array.from(document.querySelectorAll("#ctx-menu .item, #ctx-submenu .item")).filter((row) => row.getClientRects().length > 0).map((row) => row.dataset.ui ?? "")`);
				return this.until(id ? `the menu ${id}` : "no menu", async () => {
					const rows = await shown();
					return id ? rows.some((row) => row.startsWith(id + ".")) : rows.length === 0;
				}, timeout, () => this.menuText());
			}
			case "expectMenuItem": {
				const id = s.expectMenuItem as string;
				const dimmed = s.dimmed as boolean | undefined;
				const lit = s.lit as boolean | undefined;
				const said = `${dimmed === undefined ? "" : dimmed ? " dimmed" : " not dimmed"}${lit === undefined ? "" : lit ? " lit" : " not lit"}`;
				return this.until(`the menu item ${id}${said}`, () => this.ev<boolean>(`(() => {
					const row = Array.from(document.querySelectorAll('#ctx-menu [data-ui="${id}"], #ctx-submenu [data-ui="${id}"]')).find((row) => row.getClientRects().length > 0);
					return !!row && (${dimmed === undefined} || row.classList.contains("disabled") === ${!!dimmed}) && (${lit === undefined} || row.classList.contains("lit") === ${!!lit});
				})()`), timeout, () => this.menuText());
			}
			case "expectButton": {
				const id = s.expectButton as string;
				const scope = this.scopeOf(id, pane, "button");
				const state = () => this.ev<{ shown: boolean; dimmed: boolean; lit: boolean }>(`(() => {
					const all = Array.from(document.querySelectorAll(${JSON.stringify(scope)})).flatMap((root) => Array.from(root.querySelectorAll('[data-ui="${id}"]')));
					const shown = all.find((found) => found.getClientRects().length > 0 && !found.closest("[hidden]"));
					const one = shown ?? all[0];
					if (!one) return { shown: false, dimmed: false, lit: false };
					return {
						shown: !!shown,
						dimmed: !!one.disabled || one.classList.contains("nav-inactive") || one.classList.contains("disabled") || !!one.closest(".disabled"),
						lit: one.classList.contains("active") || one.getAttribute("aria-pressed") === "true" || one.dataset.state === "connected",
					};
				})()`);
				return this.until(`the button ${id} as asked`, async () => {
					const now = await state();
					for (const key of ["shown", "dimmed", "lit"] as const) if (s[key] !== undefined && now[key] !== s[key]) return false;
					return true;
				}, timeout, async () => JSON.stringify(await state()));
			}
			case "expectTabs": {
				const count = s.expectTabs as number;
				const active = s.active === undefined ? null : valueOf(s.active as Value);
				const titles = (s.titles as string[] | undefined) ?? null;
				const tabs = () => this.ev<{ count: number; active: string; titles: string[] }>(`(() => {
					const tabs = Array.from(document.querySelectorAll("#tabs-${pane} .tab"));
					return {
						count: tabs.length, active: tabs.find((tab) => tab.classList.contains("active"))?.querySelector(".label")?.textContent ?? "",
						titles: tabs.map((tab) => tab.querySelector(".label")?.textContent ?? ""),
					};
				})()`);
				return this.until(`${count} tabs${active === null ? "" : `, ${active} shown`}${titles === null ? "" : ` ${JSON.stringify(titles)}`}`, async () => {
					const now = await tabs();
					return now.count === count && (active === null || now.active === active) && (titles === null || JSON.stringify(now.titles) === JSON.stringify(titles));
				}, timeout, async () => JSON.stringify(await tabs()));
			}
			case "expectFile":
			case "expectNoFile": {
				const path = join(this.session.home, s[verb] as string);
				const content = s.content as string | undefined;
				const want = verb === "expectFile";
				return this.until(`${want ? "" : "no "}file ${s[verb]}${content === undefined ? "" : " with its content"}`, async () => {
					if (!existsSync(path)) return !want;
					if (!want) return false;
					return content === undefined || readFileSync(path, "utf8") === content;
				}, timeout);
			}
			case "expectViewer": {
				const want = s.expectViewer as boolean;
				const text = s.text === undefined ? null : valueOf(s.text as Value);
				const line = s.line as number | undefined;
				// the web shows a pane's file in the other pane's viewer: either pane's; a text's rows
				// (not its status line), its first row's line as the rows say it ("~" while estimated)
				const viewer = () => this.ev<{ shown: boolean; text: string; line: string }>(`(() => {
					const shown = ["left", "right"].filter((side) => {
						const viewer = document.getElementById("quick-viewer-" + side);
						return !!viewer && !viewer.hidden && viewer.getClientRects().length > 0;
					});
					const body = (side) => document.getElementById("qv-body-" + side);
					return {
						shown: shown.length > 0,
						text: shown.map((side) => (body(side)?.querySelector(".qv-lines") ?? body(side))?.textContent ?? "").join("\\n"),
						line: shown.map((side) => body(side)?.querySelector(".qv-lines")?.dataset.line ?? "").join(" "),
					};
				})()`);
				return this.until(`the viewer ${want ? "showing" : "closed"}${line === undefined ? "" : ` at line ${line}`}`, async () => {
					const now = await viewer();
					return now.shown === want && (!want || ((text === null || now.text.includes(text)) && (line === undefined || now.line === String(line))));
				}, timeout, async () => { const now = await viewer(); return JSON.stringify({ ...now, text: now.text.slice(0, 160) }); });
			}
			case "expectSetting": {
				const key = s.expectSetting as string;
				const value = valueOf(s.value as Value);
				return this.until(`the setting ${key} = ${value}`, async () => (this.workspace?.setting(key) ?? "") === value, timeout, async () => `${this.workspace?.setting(key)}`);
			}
			case "expectTheme": {
				const value = valueOf(s.expectTheme as Value);
				const theme = () => this.workspace?.state?.themes?.[ui] ?? "";
				return this.until(`the ${ui} theme ${value}`, async () => theme() === value, timeout, async () => theme());
			}
			case "expectTerminal": {
				const text = valueOf(s.expectTerminal as Value);
				const shown = () => this.ev<string>(`Array.from(document.querySelectorAll('.pane[data-pane="${pane}"] .term-wrap, .pane[data-pane="${pane}"] .term-host')).filter((wrap) => wrap.getClientRects().length > 0).map((wrap) => Array.from(wrap.querySelectorAll(".gft-terminal")).map((element) => GoFrameworkTerminal.of(element)?.text() ?? "").join("\\n")).join("\\n")`);
				return this.until(`the terminal showing ${text}`, async () => (await shown()).includes(text), timeout, async () => (await shown()).replace(/\s+/g, " ").trim().slice(-500));
			}
		}
	}

	async cursorName(pane: string): Promise<string | null> {
		return this.ev<string | null>(`(() => {
			const cell = document.querySelector('.pane[data-pane="${pane}"] .list .row.cursor .cell.name');
			if (!cell) return null;
			return ((cell.classList.contains("search-relpath") ? cell.textContent : cell.childNodes[0]?.textContent) ?? "").trim();
		})()`);
	}

	/** tabTitles are a pane's tabs' titles, in the strip's order. */
	async tabTitles(pane: string): Promise<string[]> {
		return this.ev<string[]>(`Array.from(document.querySelectorAll("#tabs-${pane} .tab")).map((tab) => tab.querySelector(".label")?.textContent ?? "")`);
	}

	async menuText(): Promise<string> {
		return JSON.stringify(await this.ev(`Array.from(document.querySelectorAll("#ctx-menu .item, #ctx-submenu .item")).filter((row) => row.getClientRects().length > 0).map((row) => (row.dataset.ui ?? "") + ":" + row.textContent.trim())`));
	}

	// --- a scenario ---

	async run(name: string, scenario: Scenario): Promise<Result> {
		const started = Date.now();
		if (scenario.uis && !scenario.uis.includes(ui)) return { scenario: name, status: "skip", note: `for ${scenario.uis.join(", ")}` };
		// the page and the driver let go of the daemon first: it stops at once without clients
		await this.cdp.navigate("about:blank");
		await this.closeConnection?.();
		this.closeConnection = null;
		this.workspace = null;
		const reset = await new Promise<number | null>((done) => {
			const child = spawn(this.session.reset[0]!, this.session.reset.slice(1), { stdio: ["ignore", "inherit", "inherit"] });
			child.on("exit", done);
			child.on("error", () => done(-1));
		});
		if (reset !== 0) return { scenario: name, status: "fail", note: "the reset failed" };
		await this.cdp.navigate(this.page);
		let index = -1;
		try {
			await this.attachWorkspace();
			await this.until("the page's rows", async () => (await this.rows("left")).length > 1, 10000);
			this.cdp.take();
			const skipped: number[] = [];
			for (index = 0; index < scenario.steps.length; index++) {
				const step = scenario.steps[index]!;
				if (step.uis && !step.uis.includes(ui)) {
					skipped.push(index);
					continue;
				}
				try {
					const at = Date.now();
					await this.step(step);
					if (process.env.CONTRACT_DEBUG) console.log(`  ${index} ${Date.now() - at} ms ${JSON.stringify(step)}`);
				} catch (error) {
					if (error instanceof Skip) skipped.push(index);
					else throw error;
				}
			}
			const problems = this.cdp.take();
			const notes = [skipped.length ? `steps ${skipped.join(", ")} not the web's` : "", problems.length ? `the page said: ${problems.join("; ")}` : ""].filter(Boolean);
			return { scenario: name, status: "pass", ms: Date.now() - started, ...(notes.length ? { note: notes.join("; ") } : {}) };
		} catch (error) {
			const problems = this.cdp.take();
			return {
				scenario: name, status: "fail", step: index, ms: Date.now() - started,
				note: `${index >= 0 && index < scenario.steps.length ? JSON.stringify(scenario.steps[index]) + ": " : ""}${(error as Error).message}${problems.length ? `; the page said: ${problems.join("; ")}` : ""}`,
			};
		}
	}
}

/** normalPlace writes a place from the home without a trailing "/" (an archive's root keeps its "!/"). */
function normalPlace(text: string): string {
	const trimmed = text.replace(/\/+$/, "");
	return trimmed.endsWith("!") ? trimmed + "/" : trimmed;
}

async function main(): Promise<void> {
	const sessionFile = process.env.CONTRACT_SESSION;
	const resultsFile = process.env.CONTRACT_RESULTS ?? "results-web.json";
	if (!sessionFile) throw new Error("CONTRACT_SESSION is not set (contract/run -hold starts a session)");
	const session = JSON.parse(readFileSync(sessionFile, "utf8")) as Session;
	const scenarios = process.env.CONTRACT_SCENARIOS ?? join(repo, "contract", "scenarios");
	const contract = JSON.parse(readFileSync(process.env.CONTRACT_FILE ?? join(repo, "contract", "contract.json"), "utf8")) as Contract;
	const only = [...(process.env.CONTRACT_ONLY ?? "").split(","), ...process.argv.slice(2)].filter(Boolean);
	const ids = idsOf(contract);

	// the page's server and the browser, on the session's ports
	const [pagePort, devtoolsPort] = session.ports as [number, number];
	const bin = join(session.work, "bin", "commander-wui");
	const built = spawnSync("go", ["build", "-o", bin, "."], {
		cwd: repo, stdio: ["ignore", "inherit", "inherit"],
		env: { ...process.env, GOPROXY: "off", GOFLAGS: "", GOCACHE: process.env.GOCACHE || join(session.work, "gocache"), GOTMPDIR: process.env.GOTMPDIR || session.work },
	});
	if (built.status !== 0) throw new Error("go build commander-wui failed");
	const children: ChildProcess[] = [];
	const stop = () => {
		for (const child of children) child.kill("SIGTERM");
	};
	process.on("exit", stop);
	const log = openSync(join(session.work, "web.log"), "a");
	children.push(spawn(bin, [], {
		env: { ...session.env, COMMANDER_WUI_LISTEN: `127.0.0.1:${pagePort}`, COMMANDER_WUI_DAEMON: session.daemon },
		stdio: ["ignore", log, log],
	}));
	const profile = join(session.work, "chromium");
	rmSync(profile, { recursive: true, force: true });
	mkdirSync(profile, { recursive: true });
	children.push(chromium(devtoolsPort, profile));

	const driver = new Driver(session, contract, `http://127.0.0.1:${pagePort}/`);
	driver.cdp = await CDP.attach(devtoolsPort);
	// sign the browser in once: a launch link from commander-wui link, which
	// the page exchanges for its session cookie (kept in the profile); made
	// once the server answers, since a link made before it started is refused
	for (let tries = 0; ; tries++) {
		try {
			await fetch(`http://127.0.0.1:${pagePort}/`);
			break;
		} catch (error) {
			if (tries > 100) throw error;
			await new Promise((done) => setTimeout(done, 100));
		}
	}
	const linked = spawnSync(bin, ["link"], {
		env: { ...session.env, COMMANDER_WUI_LISTEN: `127.0.0.1:${pagePort}`, COMMANDER_WUI_DAEMON: session.daemon }, encoding: "utf8",
	});
	if (linked.status !== 0) throw new Error(`commander-wui link failed: ${linked.stderr}`);
	await driver.cdp.navigate(linked.stdout.trim());
	const results: Result[] = [];
	try {
		for (const file of readdirSync(scenarios).filter((name) => name.endsWith(".json") && !name.startsWith("_")).sort()) {
			const name = file.slice(0, -5);
			if (only.length && !only.includes(name)) continue;
			const scenario = JSON.parse(readFileSync(join(scenarios, file), "utf8")) as Scenario;
			const problems = check(scenario, ids);
			const result = problems.length ? { scenario: name, status: "fail" as const, note: `the scenario: ${problems.join("; ")}` } : await driver.run(name, scenario);
			results.push(result);
			console.log(`${result.status.padEnd(4)} ${name}${result.ms !== undefined ? ` (${result.ms} ms)` : ""}${result.note ? `: ${result.note}` : ""}`);
		}
	} finally {
		await driver.closeConnection?.();
		driver.cdp.close();
		stop();
	}
	const out: Results = { ui, results };
	writeFileSync(resultsFile, JSON.stringify(out, null, "\t") + "\n");
}

main().then(() => process.exit(0), (error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
