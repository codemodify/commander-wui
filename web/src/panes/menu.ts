// The context menu (#ctx-menu) and its submenu (#ctx-submenu), as the old
// UI drew them: items with an icon, a label, an optional subtitle, a
// submenu, buttons at their right edge. An item may carry a letter, shown
// before it: the letter picks it from the keyboard (menuLetter, for every
// menu shown in #ctx-menu, the features' too). Every menu has a cursor, as
// the desktop's and the terminal's menus: on its first item as it opens,
// moved by the arrows, Home and End (menuKey), Enter picks its item; the
// pointer moves it too, so that one row is lit.

export interface RightAction {
	/** id is the button's in uitable.ts, on it as data-ui. */
	id?: string;
	icon?: string;
	label?: string;
	title?: string;
	color?: "green";
	run: () => void;
}

export interface MenuItem {
	/** id is the item's in uitable.ts ("menu.item"), on its row as data-ui. */
	id?: string;
	/** key is the letter that picks the item (or opens its submenu) while the menu shows. */
	key?: string;
	label?: string;
	/** icon is a sprite icon's ID ("icon-copy"); emoji stands in for one. */
	icon?: string;
	emoji?: string;
	subtitle?: string;
	disabled?: boolean;
	/** lit is a toggle's state: true shows it checked (✓); undefined for an item that is no toggle. */
	lit?: boolean;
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

/** letterCell is an item's letter as its menu shows it (blank for an item without one, so that the labels line up). */
function letterCell(key: string | undefined): HTMLElement {
	const cell = document.createElement("span");
	cell.className = "ctx-key";
	cell.textContent = key ?? "";
	return cell;
}

function buildItem(item: MenuItem, anyIcon: boolean, anyKey: boolean, onLeaf: () => void): HTMLElement {
	if (item.separator) {
		const line = document.createElement("div");
		line.className = "ctx-sep";
		return line;
	}
	const row = document.createElement("div");
	const parent = !!item.children?.length;
	const right = item.right ?? [];
	row.className = "item" + (item.disabled ? " disabled" : "") + (item.lit ? " lit" : "") + (parent ? " has-children" : "") + (right.length ? " has-right-action" : "");
	if (item.id) row.dataset.ui = item.id;
	if (item.key) row.dataset.key = item.key.toUpperCase();
	if (anyKey) row.appendChild(letterCell(item.key));
	if (item.icon) row.appendChild(glyph(item.icon));
	else if (item.emoji || item.lit) {
		const emoji = document.createElement("span");
		emoji.className = "glyph-emoji";
		emoji.textContent = item.emoji ?? "✓";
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
		row.addEventListener("click", (event) => {
			event.stopPropagation();
			if (!item.disabled) openSubmenu(row, item.children!);
		});
	}
	right.forEach((action, index) => {
		const button = document.createElement("span");
		button.className = "ctx-right-action" + (action.color ? " ctx-right-action-" + action.color : "") + (index > 0 ? " ctx-right-action-extra" : "");
		button.title = action.title ?? "";
		if (action.id) button.dataset.ui = action.id;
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
	return items.some((item) => item.icon || item.emoji || item.lit !== undefined);
}

function hasKey(items: MenuItem[]): boolean {
	return items.some((item) => item.key);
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
	const anyKey = hasKey(children);
	submenu.replaceChildren(...children.map((child) => buildItem(child, anyIcon, anyKey, () => {})));
	cursorAtFirst(submenu);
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
	const anyKey = hasKey(items);
	menu.replaceChildren(
		...items.map((item) => {
			const row = buildItem(item, anyIcon, anyKey, () => {});
			if (!item.children?.length) row.addEventListener("mouseenter", () => (submenuElement().style.display = "none"));
			return row;
		}),
	);
	cursorAtFirst(menu);
	place(menu, x, y);
}

/** showMenuBelow opens the menu under an element. */
export function showMenuBelow(anchor: Element, items: MenuItem[]): void {
	const rect = anchor.getBoundingClientRect();
	showMenu(rect.left, rect.bottom, items);
}

/** letterScope is where a letter picks now: the submenu while it shows, else the menu; null when no menu shows. */
function letterScope(): HTMLElement | null {
	if (!menuOpen()) return null;
	const submenu = submenuElement();
	return submenu.style.display === "block" ? submenu : menuElement();
}

/** menuHasLetters tells whether the menu showing (its submenu, when that shows) has items picked by a letter. */
export function menuHasLetters(): boolean {
	return !!letterScope()?.querySelector(":scope > .item[data-key]");
}

/**
 * menuLetter picks the item of the menu showing (of its submenu, when that
 * shows) whose letter was typed: it runs, or opens its submenu. A dimmed
 * item's letter does nothing; of two items sharing a letter, the first not
 * dimmed is picked.
 */
export function menuLetter(letter: string): void {
	const scope = letterScope();
	if (!scope) return;
	const wanted = letter.toUpperCase();
	// two items may share a letter where they are never active together for long (R: leave a
	// terminal, the quick viewer's format): the first not dimmed is picked
	const row = Array.from(scope.querySelectorAll<HTMLElement>(":scope > .item[data-key]"))
		.find((found) => found.dataset.key === wanted && !found.classList.contains("disabled"));
	row?.click();
}

/** CursorKey is a key that moves a menu's cursor. */
export type CursorKey = "ArrowUp" | "ArrowDown" | "Home" | "End";

/**
 * stepCursor is the row a menu's cursor goes to on a key, as the desktop's
 * and the terminal's menus move theirs: Up and Down to the row before or
 * after that can take it, around the ends; Home and End to the first and
 * the last. selectable says which rows can take it (no separator, dimmed,
 * inert or header row can); at is where the cursor is, -1 for nowhere (Down
 * then lands on the first, Up on the last). It is -1 when no row can.
 */
export function stepCursor(selectable: readonly boolean[], at: number, key: CursorKey): number {
	const first = selectable.indexOf(true);
	if (first < 0) return -1;
	const last = selectable.lastIndexOf(true);
	if (key === "Home") return first;
	if (key === "End") return last;
	const n = selectable.length;
	if (at < 0 || at >= n) return key === "ArrowDown" ? first : last;
	const step = key === "ArrowDown" ? 1 : -1;
	for (let i = at, k = 0; k < n; k++) {
		i = (i + step + n) % n;
		if (selectable[i]) return i;
	}
	return at;
}

/** canTake tells whether a menu's row can take the cursor: an item, not dimmed, inert or a section's header. */
function canTake(row: Element): boolean {
	const list = row.classList;
	return list.contains("item") && !list.contains("disabled") && !list.contains("inert") && !list.contains("header");
}

function rowsOf(scope: HTMLElement): HTMLElement[] {
	return Array.from(scope.children) as HTMLElement[];
}

function setCursor(scope: HTMLElement, index: number): void {
	const rows = rowsOf(scope);
	rows.forEach((row, i) => row.classList.toggle("cursor", i === index));
	rows[index]?.scrollIntoView?.({ block: "nearest" });
}

/** followed are the menus whose cursor follows the pointer already. */
const followed = new WeakSet<HTMLElement>();

/**
 * cursorAtFirst puts the cursor of a menu just shown (#ctx-menu, or
 * #ctx-submenu) on its first row that can take it, and has it follow the
 * pointer. Both of the page's menu builders call it (features/menu.ts too).
 */
export function cursorAtFirst(scope: HTMLElement): void {
	setCursor(scope, stepCursor(rowsOf(scope).map(canTake), -1, "Home"));
	if (followed.has(scope)) return;
	followed.add(scope);
	scope.addEventListener("mouseover", (event) => {
		const row = (event.target as Element | null)?.closest?.(".item");
		if (row && row.parentElement === scope && canTake(row)) setCursor(scope, rowsOf(scope).indexOf(row as HTMLElement));
	});
}

/** menuChord tells whether a chord is one of menuKey's. */
export function menuChord(chord: string): boolean {
	return chord === "ArrowUp" || chord === "ArrowDown" || chord === "Home" || chord === "End" || chord === "Enter" || chord === "ArrowRight" || chord === "ArrowLeft";
}

/**
 * menuKey moves through the menu showing (its submenu, when that shows)
 * from the keyboard: Up, Down, Home and End move the cursor (stepCursor),
 * Enter picks the cursor's item (it runs, or opens its submenu), Right
 * opens the cursor's submenu, Left closes the submenu. Escape stays the
 * page's (it closes the menu, as the desktop's closes its whole chain). It
 * tells whether it took the key.
 */
export function menuKey(chord: string): boolean {
	const scope = letterScope();
	if (!scope || !menuChord(chord)) return false;
	const rows = rowsOf(scope);
	const at = rows.findIndex((row) => row.classList.contains("cursor") && canTake(row));
	switch (chord) {
		case "ArrowUp":
		case "ArrowDown":
		case "Home":
		case "End":
			setCursor(scope, stepCursor(rows.map(canTake), at, chord));
			break;
		case "Enter":
			if (at >= 0) rows[at]!.click();
			break;
		case "ArrowRight":
			if (at >= 0 && rows[at]!.classList.contains("has-children")) rows[at]!.click();
			break;
		case "ArrowLeft":
			if (scope === submenuElement()) scope.style.display = "none";
			break;
	}
	return true;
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
