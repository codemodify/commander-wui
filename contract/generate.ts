// generate writes contract.json: the web's features, read from the web's
// own code, which the desktop and terminal UIs are held to. The keys come
// from web/src/panes/keytable.ts and the help (features/header.ts); the
// buttons, fields and dialogs index.html holds from its data-ui attributes
// (data-action, data-kind, data-shows, data-dimmed, data-lit, data-menu,
// data-right-menu, data-uis; data-title the contract's words where the
// page's are set as it runs; data-text the words the code puts in an
// element), and each dialog's layout from its markup and the page's CSS
// (the footer's order and sides);
// the ones the code makes, the menus and the conditions from
// web/src/uitable.ts; the file list's columns from panes/shared.ts's
// DefaultColumns (what /columns.json serves: commander's pkg/columns), its
// rows' icons and names from uitable.ts's fileList, its header's case from
// the page's CSS; the settings from features/settings.ts, filetypes.ts
// and themes.ts. web/build.sh runs it; web/src/contract.test.ts fails when
// the file is stale, and when index.html has a button with no ID.
//
// usage: node contract/generate.ts [--check]   (--check: exit 1 when contract.json is stale)

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bindingUIs, bindings, boundElsewhere, filesOnly, inTerminal, letterMenus, notInWeb, type LetterItem } from "../web/src/panes/keytable.ts";
import { keymap } from "../web/src/features/header.ts";
import {
	buttons, conditions, dialogs as codeDialogs, fieldSettings, fileList, lists, menus, otherFields, prompts,
	type BarItem, type ButtonDef, type DialogDef, type LayoutItem, type ListDef, type MenuDef, type MenuItemDef, type OtherFieldDef, type PromptDef,
} from "../web/src/uitable.ts";
import { programs } from "../web/src/features/settings.ts";
import { DefaultColumns } from "../web/src/panes/shared.ts";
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

/** decode turns the entities index.html uses into their characters. */
function decode(raw: string): string {
	return raw.replace(/&nbsp;/g, " ").replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function words(node: HtmlNode): string {
	return decode(text(node)).replace(/\s+/g, " ").trim();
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
	textWhen?: Record<string, string>;
	titleWhen?: Record<string, string>;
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
	uis?: string[];
	setting?: { key: string; values: string[]; default: string };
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
	lit?: string;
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
	layout: Layout;
}

/** Layout is a dialog as the web lays it out: its title, the X, the header's other buttons, the body's items top to bottom, the button bar left to right, and the words the code says in it (prompts). */
export interface Layout {
	title: string;
	close: boolean;
	header?: { button: string; label: string }[];
	items: LayoutItem[];
	footer: BarItem[];
	prompts?: (PromptDef & { id: string })[];
}

export interface Setting {
	key: string;
	kind: string;
	about: string;
	values?: string[];
	default?: string | string[];
}

/** FileList is the file list: its columns left to right, its header's words, its rows' icons by kind, its names' words. */
export interface FileList {
	columns: { id: string; title: string; align: string; sortable: boolean }[];
	header: { case: "upper" | "as is"; sortMark: { ascending: string; descending: string } };
	rowIcons: { kind: string; icon: string; about: string }[];
	name: { text: string; about: string };
	found: { text: string; about: string };
	link: { text: string; icon: string; about: string };
	computing: { icon: string; title: string; about: string };
}

export interface Contract {
	about: string;
	version: number;
	keys: {
		bindings: { chord: string; action: string; filesOnly?: true; inTerminal?: true; uis?: string[] }[];
		printable: string;
		elsewhere: { chord: string; by: string }[];
		notInWeb: string[];
		help: { section: string; keys: string; does: string }[];
	};
	buttons: Button[];
	fields: Field[];
	menus: Menu[];
	dialogs: Dialog[];
	list: FileList;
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
			if (node.attrs["data-about"]) field.about = node.attrs["data-about"];
			if (shows) field.shows = shows;
			if (dimmed) field.dimmed = dimmed;
			if (node.attrs["data-uis"]) field.uis = list(node.attrs["data-uis"]);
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
		const shown = node.attrs["data-text"] !== undefined ? decode(node.attrs["data-text"]) : words(node);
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
	const rules = css(root);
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
			layout: layoutOf(node, found, rules, problems),
		});
	}
	return { buttons: [...found.buttons.values()], fields: [...found.fields.values()], dialogs: found.dialogs };
}

// --- a dialog's layout, read from its markup and the page's CSS ----------------

/** CssRule is a rule of the page's styles that places a dialog footer's buttons: its selector's parts, its order and whether it pushes right (margin-left: auto). */
interface CssRule {
	dialog: string | null;
	footerHas: string | null;
	footerHasNot: string | null;
	target: string;
	order?: number;
	pushes?: boolean;
}

/** css reads the rules index.html's styles have for a dialog footer's children (".dlg-footer .cancel { order: 1 }", "#ops-queue-dialog .dlg-footer #ops-queue-run-all { margin-left: auto }"). */
function css(root: HtmlNode): CssRule[] {
	const rules: CssRule[] = [];
	const styles = [...walk(root)].filter((node) => node.tag === "style").map((node) => text(node).replace(/\/\*[\s\S]*?\*\//g, ""));
	for (const style of styles) {
		for (const match of style.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
			const declarations = match[2]!;
			const order = /(?:^|;)\s*order\s*:\s*(-?\d+)/.exec(declarations);
			const pushes = /(?:^|;)\s*margin-left\s*:\s*auto/.test(declarations);
			if (!order && !pushes) continue;
			for (const selector of match[1]!.split(",")) {
				const parts = selector.trim().split(/\s+/);
				const footer = parts.findIndex((part) => part.startsWith(".dlg-footer"));
				if (footer < 0 || footer !== parts.length - 2) continue;
				const footerPart = parts[footer]!;
				const rule: CssRule = {
					dialog: parts.slice(0, footer).find((part) => part.startsWith("#"))?.slice(1) ?? null,
					footerHas: /^\.dlg-footer:has\(([^)]+)\)$/.exec(footerPart)?.[1] ?? null,
					footerHasNot: /^\.dlg-footer:not\(:has\(([^)]+)\)\)$/.exec(footerPart)?.[1] ?? null,
					target: parts[footer + 1]!,
				};
				if (order) rule.order = Number(order[1]);
				if (pushes) rule.pushes = true;
				rules.push(rule);
			}
		}
	}
	return rules;
}

/** matches tells whether a simple selector (".class", "#id", "tag.class") names a node. */
function matches(node: HtmlNode, selector: string): boolean {
	const tag = /^[a-z][\w-]*/.exec(selector)?.[0];
	if (tag && node.tag !== tag) return false;
	const classes = node.attrs.class?.split(/\s+/) ?? [];
	for (const part of selector.matchAll(/([.#])([\w-]+)/g)) {
		if (part[1] === "#" ? node.attrs.id !== part[2] : !classes.includes(part[2]!)) return false;
	}
	return true;
}

const elements = (node: HtmlNode) => node.children.filter((child): child is HtmlNode => typeof child !== "string");
const hasClass = (node: HtmlNode, name: string) => !!node.attrs.class?.split(/\s+/).includes(name);

interface Found {
	buttons: Map<string, Button>;
	fields: Map<string, Field>;
}

/** layoutOf reads a <dialog>'s layout: the header's title and buttons, the body's items, the footer's buttons in the order and on the side the page's CSS puts them. */
function layoutOf(dialog: HtmlNode, found: Found, rules: CssRule[], problems: string[]): Layout {
	const id = dialog.attrs["data-ui"]!;
	const all = [...walk(dialog)];
	const header = all.find((node) => hasClass(node, "dlg-header"));
	const titleNode = header ? [...walk(header)].find((node) => node.tag === "span") : undefined;
	const hidden = (node: HtmlNode) => node.attrs["data-shows"] === "alwaysHidden";
	const labelFor = new Map<string, string>();
	const idToUi = new Map<string, string>();
	for (const node of all) if (node.attrs.id && node.attrs["data-ui"]) idToUi.set(node.attrs.id, node.attrs["data-ui"]);
	const hiddenIds = new Set(all.filter(hidden).map((node) => node.attrs.id).filter(Boolean));
	for (const node of all) if (node.tag === "label" && node.attrs.for && idToUi.has(node.attrs.for)) labelFor.set(idToUi.get(node.attrs.for)!, words(node));
	const skip = (node: HtmlNode) => node.tag === "style" || node.tag === "script" || hidden(node) || (node.tag === "label" && !!node.attrs.for && hiddenIds.has(node.attrs.for));

	/** shown is the words a node shows: data-text where the code sets them; buttons' words left out when told. Elements apart are words apart (a flex row's "Code:" and its code), inline ones not. */
	const inline = new Set(["a", "b", "i", "u", "em", "strong", "kbd"]);
	const shown = (node: HtmlNode, withoutButtons: boolean): string => {
		const raw = (one: HtmlNode): string => {
			if (one.attrs["data-text"] !== undefined) return decode(one.attrs["data-text"]);
			let out = "";
			for (const child of one.children) {
				if (typeof child === "string") out += decode(child).replace(/[ \t\r\n]+/g, " ");
				else if (!skip(child) && !(withoutButtons && child.attrs["data-ui"] && found.buttons.has(child.attrs["data-ui"]))) {
					out += inline.has(child.tag) ? raw(child) : ` ${raw(child)} `;
				}
			}
			return out;
		};
		return raw(node).replace(/ {2,}/g, " ").replace(/ ?\n ?/g, "\n").trim();
	};
	/** dynamic tells whether the code sets words in a node. */
	const dynamic = (node: HtmlNode) => [node, ...walk(node)].some((one) => one.attrs["data-text"] !== undefined);
	const uiInside = (node: HtmlNode) => [...walk(node)].filter((inner) => inner.attrs["data-ui"] && !skip(inner) && !closest(inner, (up) => up === node ? false : skip(up)) );
	const buttonOf = (ui: string): { label: string; icon?: string } => {
		const button = found.buttons.get(ui)!;
		return { label: button.text ?? button.title, ...(button.icon ? { icon: button.icon } : {}) };
	};

	type Item = Record<string, unknown>;
	const body = (container: HtmlNode): Item[] => {
		const out: Item[] = [];
		let label: string | null = null;
		let last: Item | null = null;
		for (const child of container.children) {
			if (typeof child === "string") {
				const loose = decode(child).replace(/\s+/g, " ").trim();
				if (loose) out.push((last = { text: loose }));
				continue;
			}
			if (skip(child)) continue;
			const ui = child.attrs["data-ui"];
			const shows = child.attrs["data-shows"];
			if (child.tag === "label" && !ui) {
				if (child.attrs.for && idToUi.has(child.attrs.for)) continue;
				if (!uiInside(child).length) {
					label = words(child);
					continue;
				}
			}
			if (ui && found.fields.has(ui)) {
				const field = found.fields.get(ui)!;
				let item: Item;
				if (field.kind === "list") {
					const list: ListDef | undefined = (lists as Record<string, ListDef>)[ui];
					if (!list) problems.push(`index.html: the list ${ui} has no row in uitable.ts's lists`);
					item = { list: ui, row: list?.row ?? [], ...(list?.empty ? { empty: list.empty } : {}), ...(list?.loading ? { loading: list.loading } : {}),
						...(list?.groups ? { groups: list.groups.map((group) => ({ ...group })) } : {}), ...(list?.others ? { others: list.others } : {}),
						...(list?.sorted ? { sorted: list.sorted } : {}) };
				} else {
					item = { field: ui, kind: field.kind };
					const named = labelFor.get(ui) ?? label;
					if (named) item.label = named;
					if (field.placeholder) item.placeholder = field.placeholder;
				}
				if (field.shows) item.shows = field.shows;
				if (field.dimmed) item.dimmed = field.dimmed;
				label = null;
				out.push((last = item));
				continue;
			}
			if (ui && found.buttons.has(ui)) {
				const button = found.buttons.get(ui)!;
				if (last && ("field" in last || "list" in last || "text" in last)) (last.buttons = [...((last.buttons as string[]) ?? []), ui]);
				else out.push((last = { button: ui, ...buttonOf(ui), ...(button.shows ? { shows: button.shows } : {}) }));
				continue;
			}
			if (label !== null) {
				out.push((last = { label, text: shown(child, false) }));
				label = null;
				continue;
			}
			const heading = elements(child)[0];
			if (heading && ("data-section" in child.attrs || /^(h[1-6]|legend)$/.test(heading.tag))) {
				const inner = body({ ...child, children: child.children.filter((one) => one !== heading) });
				out.push({ section: words(heading), items: inner, ...(shows ? { shows } : {}) });
				last = null;
				continue;
			}
			const inside = uiInside(child);
			const labelled = elements(child).some((one) => one.tag === "label" && !one.attrs.for && !skip(one));
			if (labelled || inside.some((inner) => found.fields.has(inner.attrs["data-ui"]!))) {
				out.push(...body(child));
				last = null;
				continue;
			}
			// words, and the buttons among them
			const said = shown(child, true);
			const beside = inside.map((inner) => inner.attrs["data-ui"]!).filter((one) => found.buttons.has(one));
			if (said && last && ("field" in last || "button" in last) && !beside.length && !shows && !dynamic(child)) {
				last.hint = said;
				continue;
			}
			if (said) out.push((last = { text: said, ...(beside.length ? { buttons: beside } : {}), ...(shows ? { shows } : {}) }));
			else for (const one of beside) out.push((last = { button: one, ...buttonOf(one) }));
		}
		return out;
	};

	const bodies = all.filter((node) => hasClass(node, "dlg-body"));
	const items = bodies.flatMap((one) => body(one)) as LayoutItem[];

	// the footer: its children in the order the CSS gives them, the right group from the first pushed right
	const footerNode = all.find((node) => hasClass(node, "dlg-footer"));
	const footer: BarItem[] = [];
	if (footerNode) {
		const kids = elements(footerNode).filter((kid) => !skip(kid));
		const holds = (selector: string) => kids.some((kid) => matches(kid, selector));
		const applies = (rule: CssRule, kid: HtmlNode) =>
			(!rule.dialog || rule.dialog === dialog.attrs.id) && (!rule.footerHas || holds(rule.footerHas)) && (!rule.footerHasNot || !holds(rule.footerHasNot)) && matches(kid, rule.target);
		const placed = kids.map((kid, index) => {
			let order = 0;
			let pushes = /(?:^|;)\s*margin-left\s*:\s*auto/.test(kid.attrs.style ?? "");
			for (const rule of rules) {
				if (!applies(rule, kid)) continue;
				if (rule.order !== undefined) order = rule.order;
				if (rule.pushes) pushes = true;
			}
			return { kid, index, order, pushes };
		}).sort((a, b) => a.order - b.order || a.index - b.index);
		let side: "left" | "right" = "left";
		for (const { kid, pushes } of placed) {
			if (pushes) side = "right";
			const ui = kid.attrs["data-ui"];
			const item: Record<string, unknown> = {};
			if (ui && found.buttons.has(ui)) {
				Object.assign(item, { button: ui, ...buttonOf(ui) });
				const dimmed = found.buttons.get(ui)!.dimmed;
				if (dimmed) item.dimmed = dimmed;
			} else {
				const link = uiInside(kid).map((inner) => inner.attrs["data-ui"]!).find((one) => found.buttons.has(one));
				Object.assign(item, { text: shown(kid, false), ...(link ? { link } : {}) });
			}
			item.side = side;
			if (hasClass(kid, "primary")) item.primary = true;
			if (hasClass(kid, "cancel")) item.cancel = true;
			footer.push(item as unknown as BarItem);
		}
	}

	const extra = header ? [...walk(header)].filter((node) => node.attrs["data-ui"] && !hasClass(node, "dlg-x") && found.buttons.has(node.attrs["data-ui"])) : [];
	return {
		title: titleNode ? (titleNode.attrs["data-text"] !== undefined ? decode(titleNode.attrs["data-text"]) : words(titleNode)) : id,
		close: !!header && [...walk(header)].some((node) => hasClass(node, "dlg-x")),
		...(extra.length ? { header: extra.map((node) => ({ button: node.attrs["data-ui"]!, label: buttonOf(node.attrs["data-ui"]!).label })) } : {}),
		items,
		footer,
	};
}

/** promptsOf are the words the code says in a dialog (uitable.ts's prompts "<dialog>.<name>"). */
function promptsOf(dialog: string): (PromptDef & { id: string })[] {
	return Object.entries(prompts as Record<string, PromptDef>).filter(([id]) => id.startsWith(dialog + ".")).map(([id, def]) => ({ id, ...def }));
}

function fromTable(id: string, def: ButtonDef): Button {
	const button: Button = { id, where: def.where, kind: def.kind ?? "button", title: def.title };
	if (def.icon) button.icon = def.icon;
	if (def.iconWhen) button.iconWhen = { ...def.iconWhen };
	if (def.emoji) button.emoji = def.emoji;
	if (def.text) button.text = def.text;
	if (def.textWhen) button.textWhen = { ...def.textWhen };
	if (def.titleWhen) button.titleWhen = { ...def.titleWhen };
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
		if (item.lit) out.lit = item.lit;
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

/** headerCase is the case the page's CSS gives the list header's titles (".col-hdr .cell { text-transform: uppercase }"). */
function headerCase(root: HtmlNode): "upper" | "as is" {
	let found: "upper" | "as is" = "as is";
	const styles = [...walk(root)].filter((node) => node.tag === "style").map((node) => text(node).replace(/\/\*[\s\S]*?\*\//g, ""));
	for (const style of styles) {
		for (const match of style.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
			if (!match[1]!.split(",").some((selector) => /^\.col-hdr\s+\.cell$/.test(selector.trim()))) continue;
			const transform = /(?:^|;)\s*text-transform\s*:\s*([\w-]+)/.exec(match[2]!);
			if (transform) found = transform[1] === "uppercase" ? "upper" : "as is";
		}
	}
	return found;
}

/** fileListOf is the file list as the page paints it (pane.ts): its columns, its header, its rows' icons and names. */
function fileListOf(root: HtmlNode, problems: string[]): FileList {
	const kinds = fileList.rowIcons.map((one) => one.kind);
	if (kinds.join() !== "folder,file") problems.push(`fileList.rowIcons: the kinds are ${kinds.join()}, pane.ts paints folder and file`);
	if (!DefaultColumns.some((column) => column.id === "icon")) problems.push("DefaultColumns: no icon column for the rows' icons");
	return {
		columns: DefaultColumns.map((column) => ({ id: column.id, title: column.title, align: column.align, sortable: column.sortable })),
		header: { case: headerCase(root), sortMark: { ...fileList.sortMark } },
		rowIcons: fileList.rowIcons.map((one) => ({ ...one })),
		name: { ...fileList.name },
		found: { ...fileList.found },
		link: { ...fileList.link },
		computing: { ...fileList.computing },
	};
}

/** generate reads the web's code into the contract; problems found (an unnamed button, a condition nobody defines…) throw. */
export function generate(): Contract {
	const problems: string[] = [];
	const page = readFileSync(indexFile, "utf8");
	const html = fromHtml(page, problems);
	const list = fileListOf(parseHtml(page), problems);
	const all = new Map<string, Button>();
	for (const button of html.buttons) all.set(button.id, button);
	for (const [id, def] of Object.entries(buttons) as [string, ButtonDef][]) {
		if (all.has(id)) problems.push(`${id}: in index.html and in uitable.ts`);
		all.set(id, fromTable(id, def));
	}
	const fields = [...html.fields];
	const dialogs = html.dialogs.map((dialog) => ({ ...dialog, buttons: [...dialog.buttons] }));
	for (const [id, def] of Object.entries(codeDialogs) as [string, DialogDef][]) {
		dialogs.push({
			id, title: def.title, fields: def.fields.map((field) => field.id), buttons: [], ...(def.uis ? { uis: [...def.uis] } : {}),
			layout: { title: def.title, close: false, items: [...(def.layout?.items ?? [])], footer: [...(def.layout?.footer ?? [])] },
		});
	}
	for (const dialog of dialogs) {
		const said = promptsOf(dialog.id);
		if (said.length) dialog.layout.prompts = said;
		for (const prompt of said) for (const button of Object.keys(prompt.buttons ?? {})) if (!dialog.buttons.includes(button)) problems.push(`prompt ${prompt.id}: ${button} is not a button of ${dialog.id}`);
	}
	for (const id of Object.keys(prompts)) if (!dialogs.some((dialog) => id.startsWith(dialog.id + "."))) problems.push(`prompt ${id}: no dialog ${id.split(".")[0]}`);
	for (const [id, def] of Object.entries(codeDialogs)) for (const field of def.fields) fields.push({ id: field.id, where: `dialog:${id}`, kind: field.kind, ...(field.about ? { about: field.about } : {}) });
	// the fields only the other UIs have in the page's dialogs: in the
	// dialog's fields and layout after the field they follow, marked by
	// their condition so a UI without them reads the layout as the web's
	for (const [id, def] of Object.entries(otherFields) as [string, OtherFieldDef][]) {
		const dialog = dialogs.find((found) => found.id === def.dialog);
		const at = dialog?.layout.items.findIndex((item) => (item as { field?: string }).field === def.after) ?? -1;
		if (!dialog || at < 0) {
			problems.push(`${id}: no field ${def.after} in a dialog ${def.dialog}`);
			continue;
		}
		dialog.fields.splice(dialog.fields.indexOf(def.after) + 1, 0, id);
		dialog.layout.items = [...dialog.layout.items];
		dialog.layout.items.splice(at + 1, 0, { field: id, kind: def.kind, label: def.label, ...(def.hint ? { hint: def.hint } : {}), shows: def.shows });
		fields.push({ id, where: `dialog:${def.dialog}`, kind: def.kind, about: def.about, shows: def.shows, uis: [...def.uis], setting: { ...def.setting, values: [...def.setting.values] } });
	}
	// the settings the page's own fields keep per kind of renderer ("{renderer}" in the key)
	for (const [id, setting] of Object.entries(fieldSettings)) {
		const field = fields.find((found) => found.id === id);
		if (!field) problems.push(`fieldSettings: no field ${id} in index.html`);
		else field.setting = { key: setting.key, values: [...setting.values], default: setting.default };
	}
	for (const button of all.values()) {
		if (!button.where.startsWith("dialog:") || html.buttons.some((found) => found.id === button.id)) continue;
		const dialog = dialogs.find((found) => `dialog:${found.id}` === button.where);
		if (!dialog) problems.push(`${button.id}: no dialog ${button.where}`);
		else dialog.buttons.push(button.id);
		// a button the code makes in a form: the form's in the layout
		const within = (buttons as Record<string, ButtonDef>)[button.id]?.within;
		if (dialog && within) {
			const find = (items: LayoutItem[]): Record<string, unknown> | undefined => {
				for (const item of items as Record<string, unknown>[]) {
					if (item.field === within || item.list === within) return item;
					const inner: Record<string, unknown> | undefined = item.items ? find(item.items as LayoutItem[]) : undefined;
					if (inner) return inner;
				}
				return undefined;
			};
			const holder = find(dialog.layout.items);
			if (!holder) problems.push(`${button.id}: no ${within} in ${dialog.id}'s layout`);
			else holder.buttons = [...((holder.buttons as string[] | undefined) ?? []), button.id];
		}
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
	for (const button of all.values()) {
		used(button.id, [button.shows, button.lit, ...(button.dimmed ?? []), ...Object.keys(button.iconWhen ?? {}), ...Object.keys(button.textWhen ?? {}), ...Object.keys(button.titleWhen ?? {})]);
	}
	for (const field of fields) used(field.id, [field.shows, ...(field.dimmed ?? [])]);
	const items = (menu: string, list: (MenuItem | "-")[]) => {
		for (const item of list) {
			if (item === "-") continue;
			used(`${menu}.${item.id}`, [item.shows, item.lit, ...(item.dimmed ?? []), ...Object.keys(item.labelWhen ?? {})]);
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
				...(bindingUIs[chord] ? { uis: [...bindingUIs[chord]!] } : {}),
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
		list,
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
