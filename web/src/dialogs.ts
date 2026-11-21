// The page's small modal dialogs (info, confirm, input), as promises over
// the <dialog> elements index.html holds, and the close-X every dialog's
// header has. What the code says in them is uitable.ts's prompts: tell,
// ask and inputFor say one.

import { say, type PromptID } from "./uitable.ts";

function element<T extends HTMLElement>(id: string): T {
	const found = document.getElementById(id);
	if (!found) throw new Error(`index.html has no #${id}`);
	return found as T;
}

/** wireCloseButtons makes every dialog header's X close its dialog, as Esc does. */
export function wireCloseButtons(): void {
	document.addEventListener("click", (event) => {
		const x = (event.target as Element | null)?.closest?.(".dlg-x");
		x?.closest("dialog")?.close();
	});
}

/** info shows a message until the person closes it. */
export function info(message: string): Promise<void> {
	const dialog = element<HTMLDialogElement>("info-dialog");
	element("info-body").textContent = message;
	return new Promise((resolve) => {
		const done = () => {
			dialog.removeEventListener("close", done);
			resolve();
		};
		dialog.addEventListener("close", done);
		element<HTMLButtonElement>("info-close").onclick = () => dialog.close();
		dialog.showModal();
	});
}

/** confirm asks a yes or no question: true for OK (its words okWords, else "OK"). The keys start on OK, or on Cancel where cancelFirst (a question that loses data: R211). */
export function confirm(message: string, cancelFirst = false, okWords = "OK"): Promise<boolean> {
	const dialog = element<HTMLDialogElement>("confirm-dialog");
	element("confirm-body").textContent = message;
	element("confirm-ok").textContent = okWords;
	return new Promise((resolve) => {
		let answer = false;
		const done = () => {
			dialog.removeEventListener("close", done);
			resolve(answer);
		};
		dialog.addEventListener("close", done);
		element<HTMLButtonElement>("confirm-ok").onclick = () => {
			answer = true;
			dialog.close();
		};
		element<HTMLButtonElement>("confirm-cancel").onclick = () => dialog.close();
		dialog.showModal();
		element<HTMLButtonElement>(cancelFirst ? "confirm-cancel" : "confirm-ok").focus();
	});
}

export interface InputOptions {
	/** message is a line above the field. */
	message?: string;
	/** secret masks what is typed, and keeps it as typed (no trimming). */
	secret?: boolean;
}

/** input asks for a line of text: what was typed (trimmed unless secret), or null when cancelled or empty. */
export function input(title: string, initial = "", options: InputOptions = {}): Promise<string | null> {
	const dialog = element<HTMLDialogElement>("input-dialog");
	const form = element<HTMLFormElement>("input-form");
	const field = element<HTMLInputElement>("input-field");
	const message = element("input-message");
	element("input-title").textContent = title;
	message.textContent = options.message ?? "";
	message.hidden = !options.message;
	field.type = options.secret ? "password" : "text";
	field.value = initial;
	return new Promise((resolve) => {
		let answer: string | null = null;
		const done = () => {
			dialog.removeEventListener("close", done);
			form.onsubmit = null;
			field.type = "text";
			resolve(answer);
		};
		dialog.addEventListener("close", done);
		form.onsubmit = (event) => {
			event.preventDefault();
			const value = options.secret ? field.value : field.value.trim();
			answer = value === "" ? null : value;
			dialog.close();
		};
		element<HTMLButtonElement>("input-cancel").onclick = () => dialog.close();
		dialog.showModal();
		field.focus();
		// a name's base selected, its extension not, as file managers do
		const dot = initial.lastIndexOf(".");
		field.setSelectionRange(0, dot > 0 ? dot : initial.length);
	});
}

/** failed shows an error a call returned. */
export function failed(what: string, error: unknown): Promise<void> {
	const message = error instanceof Error ? error.message : String(error);
	return tell("info.failed", { what, error: message });
}

type Values = Readonly<Record<string, string | number>>;

/** tell shows an info prompt. */
export function tell(id: Extract<PromptID, `info.${string}`>, values: Values = {}): Promise<void> {
	return info(say(id, values).text);
}

/** ask asks a confirm prompt: true for OK. */
export function ask(id: Extract<PromptID, `confirm.${string}`>, values: Values = {}): Promise<boolean> {
	const said = say(id, values);
	return confirm(said.text, said.default === "confirm.cancel", said.buttons["confirm.ok"] || "OK");
}

/** inputFor asks an input prompt: its title, its first value, its text above the field. */
export function inputFor(id: Extract<PromptID, `input.${string}`>, values: Values = {}, options: InputOptions = {}): Promise<string | null> {
	const said = say(id, values);
	return input(said.title, said.initial, { ...options, ...(said.text ? { message: said.text } : {}) });
}

/** ViewerSearchAnswer is what the quick viewer's search dialog asks: the text, a regular expression or not, ignoring case or not. */
export interface ViewerSearchAnswer {
	text: string;
	regexp: boolean;
	ignoreCase: boolean;
}

/** viewerSearch asks what the quick viewer searches for (forward or backward), the last search's answers first; null when cancelled or empty. */
export function viewerSearch(backward: boolean, last: ViewerSearchAnswer | null): Promise<ViewerSearchAnswer | null> {
	const dialog = element<HTMLDialogElement>("viewer-search-dialog");
	const form = element<HTMLFormElement>("viewer-search-form");
	const text = element<HTMLInputElement>("viewer-search-text");
	const regexp = element<HTMLInputElement>("viewer-search-regexp");
	const ignoreCase = element<HTMLInputElement>("viewer-search-case");
	element("viewer-search-title").textContent = say(backward ? "viewerSearch.backward" : "viewerSearch.forward").title;
	text.value = last?.text ?? "";
	regexp.checked = last?.regexp ?? false;
	ignoreCase.checked = last?.ignoreCase ?? false;
	return new Promise((resolve) => {
		let answer: ViewerSearchAnswer | null = null;
		const done = () => {
			dialog.removeEventListener("close", done);
			form.onsubmit = null;
			resolve(answer);
		};
		dialog.addEventListener("close", done);
		form.onsubmit = (event) => {
			event.preventDefault();
			if (text.value !== "") answer = { text: text.value, regexp: regexp.checked, ignoreCase: ignoreCase.checked };
			dialog.close();
		};
		element<HTMLButtonElement>("viewer-search-cancel").onclick = () => dialog.close();
		dialog.showModal();
		text.focus();
		text.select();
	});
}
