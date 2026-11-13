// Small DOM helpers the features share.

import { buttons, type ButtonDef, type ButtonID } from "../uitable.ts";
/** byId returns an element index.html holds, or throws: the markup and the code go together. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
	const found = document.getElementById(id);
	if (!found) throw new Error(`index.html has no #${id}`);
	return found as T;
}

/** make makes an element with a class, a text and children. */
export function make<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	options: { className?: string; text?: string; title?: string; style?: string } = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const made = document.createElement(tag);
	if (options.className) made.className = options.className;
	if (options.text !== undefined) made.textContent = options.text;
	if (options.title) made.title = options.title;
	if (options.style) made.style.cssText = options.style;
	made.append(...children);
	return made;
}

/** glyph is a sprite's icon: <svg class="glyph"><use href="#icon-…"/></svg>. */
export function glyph(icon: string): SVGSVGElement {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("class", "glyph");
	const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
	use.setAttribute("href", `#${icon}`);
	svg.appendChild(use);
	return svg;
}

/** iconButton is the dialogs' small icon button. */
export function iconButton(icon: string, title: string, onClick: () => void, className = "icon-btn"): HTMLButtonElement {
	const button = make("button", { className, title });
	button.type = "button";
	button.appendChild(glyph(icon));
	button.onclick = (event) => {
		event.stopPropagation();
		onClick();
	};
	return button;
}

/** uiButton is iconButton for a button of uitable.ts: its icon and tooltip from there, its ID on it as data-ui. */
export function uiButton(id: ButtonID, onClick: () => void, className = "icon-btn"): HTMLButtonElement {
	const def: ButtonDef = buttons[id];
	const button = iconButton(def.icon ?? "", def.title, onClick, className);
	button.dataset.ui = id;
	return button;
}

/** svgIcon parses a source's SVG icon into an element sized as a glyph; null when it is not an SVG. */
export function svgIcon(markup: string | undefined): SVGSVGElement | null {
	if (!markup || !markup.trimStart().startsWith("<")) return null;
	const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
	const svg = parsed.documentElement;
	if (svg.nodeName.toLowerCase() !== "svg") return null;
	// an icon is a picture: nothing in it runs
	for (const node of Array.from(svg.querySelectorAll("script, foreignObject"))) node.remove();
	for (const node of Array.from(svg.querySelectorAll("*")).concat(svg)) {
		for (const attribute of Array.from(node.attributes)) {
			if (attribute.name.toLowerCase().startsWith("on")) node.removeAttribute(attribute.name);
		}
	}
	const imported = document.importNode(svg, true) as unknown as SVGSVGElement;
	imported.classList.add("glyph");
	return imported;
}

/** closeDialog closes a dialog when it is shown. */
export function closeDialog(dialog: HTMLDialogElement): void {
	if (dialog.open) dialog.close();
}

/** toast shows a short message in the page's corner for a while; error ones stay longer. */
export function toast(message: string, error = false): void {
	let holder = document.getElementById("features-toasts");
	if (!holder) {
		holder = make("div", { style: "position:fixed;right:12px;bottom:40px;z-index:200;display:flex;flex-direction:column;gap:6px;align-items:flex-end;max-width:460px" });
		holder.id = "features-toasts";
		document.body.appendChild(holder);
	}
	const note = make("div", {
		text: message,
		style: `background:var(--panel);color:var(--fg);border:1px solid ${error ? "var(--hot)" : "var(--border)"};border-left:4px solid ${error ? "var(--hot)" : "var(--accent)"};border-radius:4px;box-shadow:0 4px 12px var(--shadow);padding:8px 12px;font-size:calc(12px * var(--text-scale));white-space:pre-wrap;word-break:break-word;cursor:pointer;max-height:40vh;overflow:auto`,
	});
	note.onclick = () => note.remove();
	holder.appendChild(note);
	setTimeout(() => note.remove(), error ? 15000 : 5000);
}

/** messageOf is an error's message. */
export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
