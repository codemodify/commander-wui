// The page's context menu (#ctx-menu, #ctx-submenu): items with an icon,
// a label, a subtitle, a submenu, and buttons flush right, as the old UI's;
// an item may carry a letter, shown before it, that picks it from the
// keyboard (the panes' menuLetter, for every menu in #ctx-menu); the
// panes' menuKey moves its cursor.

import { glyph, svgIcon } from "./dom.ts";
import { cursorAtFirst } from "../panes/menu.ts";

export interface RightAction {
	/** id is the button's in uitable.ts, on it as data-ui. */
	id?: string;
	icon?: string;
	label?: string;
	title?: string;
	/** color "green" for the terminal launchers. */
	color?: "green";
	onClick: () => void;
}

export interface MenuItem {
	/** id is the item's in uitable.ts ("menu.item"), on its row as data-ui. */
	id?: string;
	/** key is the letter that picks the item while the menu shows (the panes' menuLetter reads it from the row). */
	key?: string;
	label?: string;
	icon?: string;
	/** iconSvg is a source's own SVG. */
	iconSvg?: string;
	subtitle?: string;
	title?: string;
	disabled?: boolean;
	/** inert rows do nothing when clicked (their right actions do); header rows read as a section's title. */
	inert?: boolean;
	header?: boolean;
	separator?: boolean;
	children?: MenuItem[];
	rightActions?: RightAction[];
	onClick?: () => void;
}

let wired = false;
/** shownAt is when the menu was last shown: the click that showed it is not one that hides it. */
let shownAt = 0;

function menu(): HTMLElement {
	return document.getElementById("ctx-menu")!;
}

function submenu(): HTMLElement {
	return document.getElementById("ctx-submenu")!;
}

/** hideMenu hides the menu and its submenu. */
export function hideMenu(): void {
	const main = document.getElementById("ctx-menu");
	const sub = document.getElementById("ctx-submenu");
	if (main) main.style.display = "none";
	if (sub) sub.style.display = "none";
}

function hideSubmenu(): void {
	submenu().style.display = "none";
}

/** shown is the first row of the menu shown here: the panes show theirs in the same element, and only this
 * part's menu is hidden by this part's listeners. */
let shown: Element | null = null;

function ours(): boolean {
	return shown !== null && menu().firstElementChild === shown && menu().style.display === "block";
}

function wire(): void {
	if (wired) return;
	wired = true;
	document.addEventListener("click", (event) => {
		const target = event.target as Element | null;
		if (target?.closest?.("#ctx-menu, #ctx-submenu") || event.timeStamp <= shownAt || !ours()) return;
		hideMenu();
	});
	window.addEventListener("blur", () => {
		if (ours()) hideMenu();
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && ours()) hideMenu();
	}, true);
}

function build(item: MenuItem, anyIcon: boolean, anyKey: boolean, close: () => void): HTMLElement {
	if (item.separator) {
		const separator = document.createElement("div");
		separator.className = "ctx-sep";
		return separator;
	}
	const row = document.createElement("div");
	const children = item.children ?? [];
	const actions = item.rightActions ?? [];
	row.className = ["item", item.disabled ? "disabled" : "", children.length ? "has-children" : "", actions.length ? "has-right-action" : "",
		item.inert ? "inert" : "", item.header ? "header" : ""].filter(Boolean).join(" ");
	if (item.title) row.title = item.title;
	if (item.id) row.dataset.ui = item.id;
	if (item.key) row.dataset.key = item.key.toUpperCase();
	if (anyKey) row.appendChild(Object.assign(document.createElement("span"), { className: "ctx-key", textContent: item.key ?? "" }));
	const own = item.iconSvg ? svgIcon(item.iconSvg) : null;
	if (own) row.appendChild(own);
	else if (item.icon) row.appendChild(glyph(item.icon));
	else if (anyIcon) row.appendChild(Object.assign(document.createElement("span"), { className: "glyph-placeholder" }));
	row.appendChild(Object.assign(document.createElement("span"), { textContent: item.label ?? "" }));
	if (item.subtitle) row.appendChild(Object.assign(document.createElement("span"), { className: "ctx-subtitle", textContent: item.subtitle }));
	if (!item.disabled && !item.inert && !children.length && item.onClick) {
		const onClick = item.onClick;
		row.onclick = (event) => {
			event.stopPropagation();
			close();
			onClick();
		};
	}
	if (children.length) {
		const caret = document.createElement("span");
		caret.className = "submenu-caret";
		caret.appendChild(glyph("icon-arrow-right"));
		row.appendChild(caret);
		if (!item.disabled) row.addEventListener("mouseenter", () => openSubmenu(row, children));
		row.onclick = (event) => {
			event.stopPropagation();
			if (!item.disabled) openSubmenu(row, children);
		};
	}
	actions.forEach((action, index) => {
		const button = document.createElement("span");
		button.className = "ctx-right-action" + (action.color ? ` ctx-right-action-${action.color}` : "") + (index > 0 ? " ctx-right-action-extra" : "");
		button.title = action.title ?? "";
		if (action.id) button.dataset.ui = action.id;
		if (action.icon) button.appendChild(glyph(action.icon));
		if (action.label) button.appendChild(Object.assign(document.createElement("span"), { className: "ctx-ra-label", textContent: action.label }));
		button.onclick = (event) => {
			event.stopPropagation();
			hideMenu();
			action.onClick();
		};
		row.appendChild(button);
	});
	return row;
}

function hasIcon(items: readonly MenuItem[]): boolean {
	return items.some((item) => item.icon || item.iconSvg);
}

function openSubmenu(anchor: HTMLElement, children: MenuItem[]): void {
	const sub = submenu();
	const anyIcon = hasIcon(children);
	const anyKey = children.some((child) => child.key);
	sub.replaceChildren(...children.map((child) => build(child, anyIcon, anyKey, hideMenu)));
	cursorAtFirst(sub);
	sub.style.display = "block";
	sub.style.left = "-9999px";
	sub.style.top = "-9999px";
	const size = sub.getBoundingClientRect();
	const parent = menu().getBoundingClientRect();
	const rect = anchor.getBoundingClientRect();
	const pad = 4;
	let x = rect.right;
	if (x + size.width > window.innerWidth - pad) x = Math.max(pad, parent.left - size.width);
	let y = rect.top;
	if (y + size.height > window.innerHeight - pad) y = Math.max(pad, window.innerHeight - size.height - pad);
	sub.style.left = `${x}px`;
	sub.style.top = `${y}px`;
}

/** showMenu shows items at (x, y), kept on screen. */
export function showMenu(x: number, y: number, items: MenuItem[]): void {
	wire();
	shownAt = performance.now();
	hideSubmenu();
	const main = menu();
	const anyIcon = hasIcon(items);
	const anyKey = items.some((item) => item.key);
	main.replaceChildren(...items.map((item) => build(item, anyIcon, anyKey, hideMenu)));
	shown = main.firstElementChild;
	cursorAtFirst(main);
	for (const child of Array.from(main.children)) {
		if (!child.classList.contains("has-children")) child.addEventListener("mouseenter", hideSubmenu);
	}
	main.style.left = `${x}px`;
	main.style.top = `${y}px`;
	main.style.display = "block";
	const rect = main.getBoundingClientRect();
	const pad = 4;
	if (rect.right > window.innerWidth) main.style.left = `${Math.max(pad, window.innerWidth - rect.width - pad)}px`;
	if (rect.bottom > window.innerHeight) main.style.top = `${Math.max(pad, window.innerHeight - rect.height - pad)}px`;
}
