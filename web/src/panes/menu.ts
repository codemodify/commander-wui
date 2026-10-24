// The context menu (#ctx-menu) and its submenu (#ctx-submenu), as the old
// UI drew them: items with an icon, a label, an optional subtitle, a
// submenu, buttons at their right edge.

export interface RightAction {
	icon?: string;
	label?: string;
	title?: string;
	color?: "green";
	run: () => void;
}

export interface MenuItem {
	label?: string;
	/** icon is a sprite icon's ID ("icon-copy"); emoji stands in for one. */
	icon?: string;
	emoji?: string;
	subtitle?: string;
	disabled?: boolean;
	separator?: boolean;
	children?: MenuItem[];
	right?: RightAction[];
	run?: () => void;
}

export const separator: MenuItem = { separator: true };

const SVG = "http://www.w3.org/2000/svg";

/** glyph is an icon of the sprite as an <svg>. */
export function glyph(icon: string, className = "glyph"): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("class", className);
	const use = document.createElementNS(SVG, "use");
	use.setAttribute("href", "#" + icon);
	svg.appendChild(use);
	return svg;
}

function menuElement(): HTMLElement {
	return document.getElementById("ctx-menu")!;
}

function submenuElement(): HTMLElement {
	return document.getElementById("ctx-submenu")!;
}

/** hideMenu closes the menu and its submenu. */
export function hideMenu(): void {
	menuElement().style.display = "none";
	submenuElement().style.display = "none";
}

/** menuOpen tells whether the menu shows. */
export function menuOpen(): boolean {
	return menuElement().style.display === "block";
}

function buildItem(item: MenuItem, anyIcon: boolean, onLeaf: () => void): HTMLElement {
	if (item.separator) {
		const line = document.createElement("div");
		line.className = "ctx-sep";
		return line;
	}
	const row = document.createElement("div");
	const parent = !!item.children?.length;
	const right = item.right ?? [];
	row.className = "item" + (item.disabled ? " disabled" : "") + (parent ? " has-children" : "") + (right.length ? " has-right-action" : "");
	if (item.icon) row.appendChild(glyph(item.icon));
	else if (item.emoji) {
		const emoji = document.createElement("span");
		emoji.className = "glyph-emoji";
		emoji.textContent = item.emoji;
		row.appendChild(emoji);
	} else if (anyIcon) {
		const blank = document.createElement("span");
		blank.className = "glyph-placeholder";
		row.appendChild(blank);
	}
	const text = document.createElement("span");
	text.textContent = item.label ?? "";
	row.appendChild(text);
	if (item.subtitle) {
		const subtitle = document.createElement("span");
		subtitle.className = "ctx-subtitle";
		subtitle.textContent = item.subtitle;
		row.appendChild(subtitle);
	}
	if (!item.disabled && !parent && item.run) {
		const run = item.run;
		row.addEventListener("click", (event) => {
			event.stopPropagation();
			onLeaf();
			hideMenu();
			run();
		});
	}
	if (parent) {
		const caret = document.createElement("span");
		caret.className = "submenu-caret";
		caret.appendChild(glyph("icon-arrow-right", ""));
		row.appendChild(caret);
		if (!item.disabled) row.addEventListener("mouseenter", () => openSubmenu(row, item.children!));
		row.addEventListener("click", (event) => event.stopPropagation());
	}
	right.forEach((action, index) => {
		const button = document.createElement("span");
		button.className = "ctx-right-action" + (action.color ? " ctx-right-action-" + action.color : "") + (index > 0 ? " ctx-right-action-extra" : "");
		button.title = action.title ?? "";
		if (action.icon) button.appendChild(glyph(action.icon));
		if (action.label) {
			const text = document.createElement("span");
			text.className = "ctx-ra-label";
			text.textContent = action.label;
			button.appendChild(text);
		}
		button.addEventListener("click", (event) => {
			event.stopPropagation();
			hideMenu();
			action.run();
		});
		row.appendChild(button);
	});
	return row;
}

function hasIcon(items: MenuItem[]): boolean {
	return items.some((item) => item.icon || item.emoji);
}

/** place puts a menu at (x, y), moved back on the screen when it would leave it. */
function place(element: HTMLElement, x: number, y: number): void {
	element.style.left = x + "px";
	element.style.top = y + "px";
	element.style.display = "block";
	const rect = element.getBoundingClientRect();
	const pad = 4;
	if (rect.right > window.innerWidth) element.style.left = Math.max(pad, window.innerWidth - rect.width - pad) + "px";
	if (rect.bottom > window.innerHeight) element.style.top = Math.max(pad, window.innerHeight - rect.height - pad) + "px";
}

function openSubmenu(anchor: HTMLElement, children: MenuItem[]): void {
	const submenu = submenuElement();
	const anyIcon = hasIcon(children);
	submenu.replaceChildren(...children.map((child) => buildItem(child, anyIcon, () => {})));
	// measured away from the screen first: it opens to the right of its
	// item, or flips to the left of the menu when it would not fit
	submenu.style.display = "block";
	submenu.style.left = "-9999px";
	submenu.style.top = "-9999px";
	const sub = submenu.getBoundingClientRect();
	const parent = menuElement().getBoundingClientRect();
	const rect = anchor.getBoundingClientRect();
	const pad = 4;
	let x = rect.right;
	if (x + sub.width > window.innerWidth - pad) x = Math.max(pad, parent.left - sub.width);
	let y = rect.top;
	if (y + sub.height > window.innerHeight - pad) y = Math.max(pad, window.innerHeight - sub.height - pad);
	submenu.style.left = x + "px";
	submenu.style.top = y + "px";
}

/** showMenu opens the menu at (x, y). */
export function showMenu(x: number, y: number, items: MenuItem[]): void {
	const menu = menuElement();
	submenuElement().style.display = "none";
	const anyIcon = hasIcon(items);
	menu.replaceChildren(
		...items.map((item) => {
			const row = buildItem(item, anyIcon, () => {});
			if (!item.children?.length) row.addEventListener("mouseenter", () => (submenuElement().style.display = "none"));
			return row;
		}),
	);
	place(menu, x, y);
}

/** showMenuBelow opens the menu under an element. */
export function showMenuBelow(anchor: Element, items: MenuItem[]): void {
	const rect = anchor.getBoundingClientRect();
	showMenu(rect.left, rect.bottom, items);
}

/** wireMenu closes the menu on a click elsewhere, on blur, and keeps the browser's own menu off the page (inputs keep it). */
export function wireMenu(): void {
	document.addEventListener("click", (event) => {
		if (!(event.target as Element | null)?.closest?.("#ctx-menu, #ctx-submenu")) hideMenu();
	});
	window.addEventListener("blur", hideMenu);
	document.addEventListener("contextmenu", (event) => {
		const target = event.target as Element | null;
		if (!target?.closest?.("input, textarea")) event.preventDefault();
		if (!target?.closest?.(".tab, .row, .pane-header, .term-wrap, .nav, .new-tab-btn, .bookmarks-btn, .list, .chip")) hideMenu();
	});
}
