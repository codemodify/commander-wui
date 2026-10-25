// generate writes contract.json: the web's features, read from the web's
// own code, which the desktop and terminal UIs are held to. The keys come
// from web/src/panes/keytable.ts and the help (features/header.ts); the
// buttons, fields and dialogs index.html holds from its data-ui attributes
// (data-action, data-kind, data-shows, data-dimmed, data-lit, data-menu,
// data-right-menu, data-uis; data-title the contract's words where the
// page's are set as it runs);
// the ones the code makes, the menus and the conditions from
// web/src/uitable.ts; the settings from features/settings.ts, filetypes.ts
// and themes.ts. web/build.sh runs it; web/src/contract.test.ts fails when
// the file is stale, and when index.html has a button with no ID.
//
// usage: node contract/generate.ts [--check]   (--check: exit 1 when contract.json is stale)

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bindings, boundElsewhere, filesOnly, inTerminal, letterMenus, notInWeb, type LetterItem } from "../web/src/panes/keytable.ts";
import { keymap } from "../web/src/features/header.ts";
import { buttons, conditions, dialogs as codeDialogs, menus, type ButtonDef, type DialogDef, type MenuDef, type MenuItemDef } from "../web/src/uitable.ts";
import { programs } from "../web/src/features/settings.ts";
import { customGroupsKey, defaults as typeDefaults, doubleClickKey, groups, key as typeKey } from "../web/src/features/filetypes.ts";
import { defaultTheme, themes, webRenderer } from "../web/src/features/themes.ts";

/** where the files are */
export const contractFile = fileURLToPath(new URL("./contract.json", import.meta.url));
const indexFile = fileURLToPath(new URL("../web/index.html", import.meta.url));

// --- index.html, read as a tree ---------------------------------------------

interface HtmlNode {
	tag: string;
	attrs: Record<string, string>;
	children: (HtmlNode | string)[];
	parent: HtmlNode | null;
}

const voids = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** parseHtml reads markup into a tree: enough of HTML for index.html (no implied end tags). */
export function parseHtml(html: string): HtmlNode {
	const root: HtmlNode = { tag: "#root", attrs: {}, children: [], parent: null };
	let current = root;
	html = html.replace(/<!--[\s\S]*?-->/g, "");
	const tag = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|<![^>]*>/g;
	let at = 0;
	for (let match = tag.exec(html); match; match = tag.exec(html)) {
		if (match.index > at) current.children.push(html.slice(at, match.index));
		at = tag.lastIndex;
		if (match[0].startsWith("<!")) continue;
		const [, closing, rawName, rawAttrs, selfClosing] = match;
		const name = rawName!.toLowerCase();
		if (closing) {
			for (let open: HtmlNode | null = current; open && open !== root; open = open.parent) {
				if (open.tag === name) {
					current = open.parent!;
					break;
				}
			}
			continue;
		}
		const attrs: Record<string, string> = {};
		for (const attr of rawAttrs!.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
			attrs[attr[1]!.toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? "";
		}
		const node: HtmlNode = { tag: name, attrs, children: [], parent: current };
		current.children.push(node);
		if (name === "style" || name === "script") {
			const end = html.indexOf(`</${name}>`, at);
			node.children.push(html.slice(at, end < 0 ? html.length : end));
			at = end < 0 ? html.length : end + name.length + 3;
			tag.lastIndex = at;
			continue;
		}
		if (!selfClosing && !voids.has(name)) current = node;
	}
	return root;
}

function* walk(node: HtmlNode): Generator<HtmlNode> {
	for (const child of node.children) {
		if (typeof child === "string") continue;
		yield child;
		yield* walk(child);
	}
}

function text(node: HtmlNode): string {
	return node.children.map((child) => (typeof child === "string" ? child : child.tag === "style" ? "" : text(child))).join("");
}

function words(node: HtmlNode): string {
	return text(node).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function closest(node: HtmlNode, test: (found: HtmlNode) => boolean): HtmlNode | null {
	for (let up = node.parent; up; up = up.parent) if (test(up)) return up;
	return null;
}

function icon(node: HtmlNode): string | undefined {
	for (const inner of walk(node)) if (inner.tag === "use") return (inner.attrs.href ?? inner.attrs["xlink:href"] ?? "").replace(/^#/, "") || undefined;
	return undefined;
}

const list = (value: string | undefined) => (value ? value.split(/\s+/).filter(Boolean) : undefined);

// --- the contract's shape -----------------------------------------------------

export interface Button {
	id: string;
	where: string;
	kind: string;
	icon?: string;
	iconWhen?: Record<string, string>;
	emoji?: string;
	text?: string;
	title: string;
	action?: string;
	menu?: string;
	rightMenu?: string;
	shows?: string;
	dimmed?: string[];
	lit?: string;
	uis?: string[];
}

export interface Field {
	id: string;
	where: string;
	kind: string;
	placeholder?: string;
	about?: string;
	shows?: string;
	dimmed?: string[];
}

export interface MenuItem {
	id: string;
	label: string;
	key?: string;
	path?: string;
	icon?: string;
	emoji?: string;
	action?: string;
	labelWhen?: Record<string, string>;
	shows?: string;
	dimmed?: string[];
	submenu?: string;
	children?: MenuItem[];
}

export interface Menu {
	id: string;
	title: string;
	opens: string;
	items: (MenuItem | "-")[];
	entries?: string;
	entryButtons?: string[];
}

export interface Dialog {
	id: string;
	title: string;
	fields: string[];
	buttons: string[];
	uis?: string[];
}

export interface Setting {
	key: string;
	kind: string;
	about: string;
	values?: string[];
	default?: string | string[];
}

export interface Contract {
	about: string;
	version: number;
	keys: {
		bindings: { chord: string; action: string; filesOnly?: true; inTerminal?: true }[];
		printable: string;
		elsewhere: { chord: string; by: string }[];
		notInWeb: string[];
		help: { section: string; keys: string; does: string }[];
	};
	buttons: Button[];
	fields: Field[];
	menus: Menu[];
	dialogs: Dialog[];
	settings: Setting[];
	themes: Record<string, { names: string[]; default: string }>;
	conditions: Record<string, string>;
}

// --- reading ------------------------------------------------------------------

/** fromHtml reads index.html's buttons, fields and dialogs. Every button, link and field must carry a data-ui. */
function fromHtml(html: string, problems: string[]): { buttons: Button[]; fields: Field[]; dialogs: Dialog[] } {
	const root = parseHtml(html);
	const found = { buttons: new Map<string, Button>(), fields: new Map<string, Field>(), dialogs: [] as Dialog[] };
	const dialogOf = (node: HtmlNode) => closest(node, (up) => up.tag === "dialog");
	const whereOf = (node: HtmlNode): string => {
		const dialog = dialogOf(node);
		if (dialog) return `dialog:${dialog.attrs["data-ui"] ?? dialog.attrs.id}`;
		return closest(node, (up) => "data-where" in up.attrs)?.attrs["data-where"] ?? "page";
	};
	const showsOf = (node: HtmlNode) => node.attrs["data-shows"] ?? closest(node, (up) => "data-shows" in up.attrs && !("data-where" in up.attrs && up.tag === "dialog"))?.attrs["data-shows"];
	const keep = <T extends { id: string }>(into: Map<string, T>, item: T) => {
		const before = into.get(item.id);
		// the two panes hold the same buttons: one entry, the same both times
		if (before && JSON.stringify(before) !== JSON.stringify(item)) problems.push(`index.html: ${item.id} differs between its copies`);
		into.set(item.id, item);
	};
	for (const node of walk(root)) {
		const id = node.attrs["data-ui"];
		const clickable = node.tag === "button" || node.tag === "a" || ("data-action" in node.attrs);
		const input = node.tag === "input" || node.tag === "select" || node.tag === "textarea";
		if (node.tag === "dialog") {
			if (!id) problems.push(`index.html: <dialog id="${node.attrs.id}"> has no data-ui`);
			continue;
		}
		if (!id) {
			if (clickable || input) problems.push(`index.html: <${node.tag}${node.attrs.id ? ` id="${node.attrs.id}"` : ""}${node.attrs.class ? ` class="${node.attrs.class}"` : ""}> has no data-ui`);
			continue;
		}
		const shows = showsOf(node);
		const dimmed = list(node.attrs["data-dimmed"]);
		if (input || (node.attrs["data-kind"] && !["mark", "toggle", "link"].includes(node.attrs["data-kind"]!))) {
			const kind = node.attrs["data-kind"] ?? (node.tag === "input" ? node.attrs.type || "text" : node.tag);
			const field: Field = { id, where: whereOf(node), kind };
			if (node.attrs.placeholder) field.placeholder = node.attrs.placeholder;
			if (shows) field.shows = shows;
			if (dimmed) field.dimmed = dimmed;
			keep(found.fields, field);
			continue;
		}
		const button: Button = {
			id, where: whereOf(node),
			kind: node.attrs["data-kind"] ?? (node.tag === "a" ? "link" : "button"),
			title: node.attrs["data-title"] ?? node.attrs.title ?? node.attrs["aria-label"] ?? words(node),
		};
		const glyph = icon(node);
		if (glyph) button.icon = glyph;
		const shown = words(node);
		if (shown && !node.attrs["data-title"]) button.text = shown;
		if (node.attrs["data-action"]) button.action = node.attrs["data-action"];
		if (node.tag === "a" && node.attrs.href) button.title = node.attrs.title ?? node.attrs.href;
		if (node.attrs["data-menu"]) button.menu = node.attrs["data-menu"];
		if (node.attrs["data-right-menu"]) button.rightMenu = node.attrs["data-right-menu"];
		if (shows) button.shows = shows;
		if (dimmed) button.dimmed = dimmed;
		if (node.attrs["data-lit"]) button.lit = node.attrs["data-lit"];
		if (node.attrs["data-uis"]) button.uis = list(node.attrs["data-uis"]);
		keep(found.buttons, button);
	}
	for (const node of walk(root)) {
		if (node.tag !== "dialog" || !node.attrs["data-ui"]) continue;
		const id = node.attrs["data-ui"]!;
		const header = [...walk(node)].find((inner) => inner.attrs.class?.split(/\s+/).includes("dlg-header"));
		const title = header ? [...walk(header)].find((inner) => inner.tag === "span") : undefined;
		const inside = [...walk(node)].map((inner) => inner.attrs["data-ui"]).filter((ui): ui is string => !!ui);
		found.dialogs.push({
			id,
			title: title ? words(title) : id,
			fields: inside.filter((ui) => found.fields.has(ui)),
			buttons: inside.filter((ui) => found.buttons.has(ui)),
		});
	}
	return { buttons: [...found.buttons.values()], fields: [...found.fields.values()], dialogs: found.dialogs };
}

function fromTable(id: string, def: ButtonDef): Button {
	const button: Button = { id, where: def.where, kind: def.kind ?? "button", title: def.title };
	if (def.icon) button.icon = def.icon;
	if (def.iconWhen) button.iconWhen = { ...def.iconWhen };
	if (def.emoji) button.emoji = def.emoji;
	if (def.text) button.text = def.text;
	if (def.action) button.action = def.action;
	if (def.shows) button.shows = def.shows;
	if (def.dimmed) button.dimmed = [...def.dimmed];
	if (def.lit) button.lit = def.lit;
	return button;
}

function letterItems(chord: string, items: readonly LetterItem[], path: string): MenuItem[] {
	return items.map((item) => {
		const out: MenuItem = { id: item.action ?? item.id ?? item.key, label: item.label, key: item.key, path: `${path} ${item.key}` };
		if (item.icon) out.icon = item.icon;
		if (item.action) out.action = item.action;
		if (item.children) out.children = letterItems(chord, item.children, out.path!);
		return out;
	});
}

function tableItems(items: readonly (MenuItemDef | "-")[]): (MenuItem | "-")[] {
	return items.map((item) => {
		if (item === "-") return item;
		const out: MenuItem = { id: item.id, label: item.label };
		if (item.key) out.key = item.key;
		if (item.icon) out.icon = item.icon;
		if (item.emoji) out.emoji = item.emoji;
		if (item.labelWhen) out.labelWhen = { ...item.labelWhen };
		if (item.shows) out.shows = item.shows;
		if (item.dimmed) out.dimmed = [...item.dimmed];
		if (item.submenu) out.submenu = item.submenu;
		if (item.children) out.children = tableItems(item.children) as MenuItem[];
		return out;
	});
}

function settings(): Setting[] {
	const out: Setting[] = [];
	for (const program of programs) {
		out.push({
			key: program.setting, kind: "argv",
			about: `the ${program.kind} program the daemon launches: a JSON array, the program and its arguments (${program.hint} stand for the place${program.kind === "compare" ? "s" : ""}); empty: ${program.kind === "viewer" ? "the quick viewer" : "what the system has"}`,
		});
		out.push({ key: `${program.setting}.list`, kind: "lines", about: `the ${program.kind} command lines Settings offers: a JSON array of strings`, default: [...program.defaults] });
	}
	out.push({ key: doubleClickKey, kind: "bool", about: "a double click opens a file with the system's default program", values: ["true", "false"], default: "false" });
	for (const [group, label] of groups) {
		out.push({ key: typeKey(group), kind: "list", about: `the ${label} file-type group the Exclude filters offer: comma-separated ${group === "coding_folders" ? "folder names" : "extensions"}`, default: typeDefaults[group] ?? "" });
	}
	out.push({ key: customGroupsKey, kind: "list", about: "the file-type groups a person added: comma-separated names" });
	out.push({ key: typeKey("{name}"), kind: "list", about: "a custom group's extensions, comma-separated" });
	return out;
}

/** generate reads the web's code into the contract; problems found (an unnamed button, a condition nobody defines…) throw. */
export function generate(): Contract {
	const problems: string[] = [];
	const html = fromHtml(readFileSync(indexFile, "utf8"), problems);
	const all = new Map<string, Button>();
	for (const button of html.buttons) all.set(button.id, button);
	for (const [id, def] of Object.entries(buttons) as [string, ButtonDef][]) {
		if (all.has(id)) problems.push(`${id}: in index.html and in uitable.ts`);
		all.set(id, fromTable(id, def));
	}
	const fields = [...html.fields];
	const dialogs = html.dialogs.map((dialog) => ({ ...dialog, buttons: [...dialog.buttons] }));
	for (const [id, def] of Object.entries(codeDialogs) as [string, DialogDef][]) dialogs.push({ id, title: def.title, fields: def.fields.map((field) => field.id), buttons: [], ...(def.uis ? { uis: [...def.uis] } : {}) });
	for (const [id, def] of Object.entries(codeDialogs)) for (const field of def.fields) fields.push({ id: field.id, where: `dialog:${id}`, kind: field.kind, ...(field.about ? { about: field.about } : {}) });
	for (const button of all.values()) {
		if (!button.where.startsWith("dialog:") || html.buttons.some((found) => found.id === button.id)) continue;
		const dialog = dialogs.find((found) => `dialog:${found.id}` === button.where);
		if (!dialog) problems.push(`${button.id}: no dialog ${button.where}`);
		else dialog.buttons.push(button.id);
	}

	const menuList: Menu[] = [];
	for (const [id, def] of Object.entries(menus) as [string, MenuDef][]) {
		const items: (MenuItem | "-")[] = [];
		if (def.letters) {
			const letters = letterMenus[def.letters];
			if (!letters) problems.push(`menu ${id}: no letter menu ${def.letters}`);
			else items.push(...letterItems(def.letters, letters, def.letters));
			if (def.entries) items.push("-");
		}
		items.push(...tableItems(def.items));
		const menu: Menu = { id, title: def.title, opens: def.opens, items };
		if (def.entries) menu.entries = def.entries;
		if (def.entryButtons) menu.entryButtons = [...def.entryButtons];
		menuList.push(menu);
	}

	// every name used is defined: conditions, menus, buttons
	const conditionNames = new Set(Object.keys(conditions));
	const used = (what: string, names: (string | undefined)[]) => {
		for (const name of names) if (name && !conditionNames.has(name)) problems.push(`${what}: condition "${name}" is not in uitable.ts's conditions`);
	};
	for (const button of all.values()) used(button.id, [button.shows, button.lit, ...(button.dimmed ?? []), ...Object.keys(button.iconWhen ?? {})]);
	for (const field of fields) used(field.id, [field.shows, ...(field.dimmed ?? [])]);
	const items = (menu: string, list: (MenuItem | "-")[]) => {
		for (const item of list) {
			if (item === "-") continue;
			used(`${menu}.${item.id}`, [item.shows, ...(item.dimmed ?? []), ...Object.keys(item.labelWhen ?? {})]);
			if (item.submenu && !menuList.some((found) => found.id === item.submenu) && !["volumes", "hosts"].includes(item.submenu)) problems.push(`${menu}.${item.id}: no menu ${item.submenu}`);
			if (item.children) items(menu, item.children);
		}
	};
	for (const menu of menuList) items(menu.id, menu.items);
	for (const button of all.values()) {
		for (const menu of [button.menu, button.rightMenu]) if (menu && !menuList.some((found) => found.id === menu)) problems.push(`${button.id}: no menu ${menu}`);
	}
	if (problems.length) throw new Error("contract: " + problems.join("\n  "));

	return {
		about: "commander's UI contract: the web's features, generated from commander-wui's code by contract/generate (do not edit). The desktop and terminal UIs are held to it; see contract/readme.",
		version: 1,
		keys: {
			bindings: Object.entries(bindings).map(([chord, action]) => ({
				chord, action,
				...(filesOnly.has(action) ? { filesOnly: true as const } : {}),
				...(inTerminal.has(chord) ? { inTerminal: true as const } : {}),
			})),
			printable: "a printable key: type-to-search in a pane's list; the letter of the letter menu showing",
			elsewhere: Object.entries(boundElsewhere).map(([chord, by]) => ({ chord, by })),
			notInWeb: [...notInWeb],
			help: keymap.flatMap(([section, rows]) => rows.map(([keys, does]) => ({ section, keys, does }))),
		},
		buttons: [...all.values()],
		fields,
		menus: menuList,
		dialogs,
		settings: settings(),
		themes: {
			[webRenderer]: { names: themes.map((theme) => theme.name), default: defaultTheme },
		},
		conditions: { ...conditions },
	};
}

/** render is the contract as contract.json holds it. */
export function render(contract: Contract): string {
	return JSON.stringify(contract, null, "\t") + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const fresh = render(generate());
	if (process.argv.includes("--check")) {
		let old = "";
		try {
			old = readFileSync(contractFile, "utf8");
		} catch {
			// none yet
		}
		if (old !== fresh) {
			console.error("contract/contract.json is stale: run node contract/generate.ts");
			process.exit(1);
		}
	} else writeFileSync(contractFile, fresh);
}
