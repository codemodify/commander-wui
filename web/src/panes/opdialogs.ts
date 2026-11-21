// The dialogs a copy, move or delete asks with: the op-confirm dialog
// (F5/F6/F8, paste) with its Exclude filter, and the drop dialog (a drag
// onto a pane). Both are index.html's.

import { customGroups, fileTypeGlobs, groupLabel, splitPatterns, StandardGroups } from "./rules.ts";
import { say } from "../uitable.ts";

function element<T extends HTMLElement>(id: string): T {
	const found = document.getElementById(id);
	if (!found) throw new Error(`index.html has no #${id}`);
	return found as T;
}

/** ExcludeFilter is the Exclude fieldset: the file-type groups' checkboxes and a Custom field of patterns. */
export class ExcludeFilter {
	private fieldset = document.createElement("fieldset");
	private standard: { group: string; box: HTMLInputElement }[] = [];
	private customSlot = document.createElement("span");
	private customInput = document.createElement("input");

	constructor(container: HTMLElement, private settings: () => Readonly<Record<string, string>>) {
		const fieldset = this.fieldset;
		fieldset.style.cssText = "margin:12px 0 0 0;padding:6px 10px 8px 10px;border:1px solid var(--border-subtle);border-radius:4px;font-size:calc(11px * var(--text-scale));color:var(--fg-dim)";
		const legend = document.createElement("legend");
		legend.textContent = "Exclude";
		legend.style.cssText = "padding:0 6px;font-size:calc(11px * var(--text-scale));color:var(--fg-dim)";
		fieldset.appendChild(legend);
		const groups = document.createElement("div");
		groups.style.cssText = "display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center";
		for (const [group, text] of StandardGroups) {
			const [label, box] = checkbox(text);
			groups.appendChild(label);
			this.standard.push({ group, box });
		}
		this.customSlot.style.cssText = "display:contents";
		groups.appendChild(this.customSlot);
		fieldset.appendChild(groups);
		const customRow = document.createElement("div");
		customRow.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:8px";
		const customLabel = document.createElement("label");
		customLabel.style.cssText = "white-space:nowrap";
		customLabel.textContent = "Custom:";
		const input = this.customInput;
		input.type = "text";
		input.placeholder = "*.iso, *.tmp, build";
		input.style.cssText = "flex:1 1 0;min-width:0;width:auto;background:var(--input-bg);color:var(--fg);border:1px solid var(--border-subtle);border-radius:3px;padding:3px 6px;font:inherit;font-size:calc(11px * var(--text-scale));outline:none";
		customRow.append(customLabel, input);
		fieldset.appendChild(customRow);
		container.replaceChildren(fieldset);
	}

	/** reset clears the boxes, rebuilds the custom groups' from the settings, and fills Custom with patterns. */
	reset(patterns: string[] = []): void {
		for (const { box } of this.standard) box.checked = false;
		this.customSlot.replaceChildren();
		for (const name of customGroups(this.settings())) {
			const [label, box] = checkbox(groupLabel(name));
			box.dataset.group = name;
			this.customSlot.appendChild(label);
		}
		this.customInput.value = patterns.join(", ");
	}

	/** collect is the patterns chosen: the checked groups' and the typed ones. */
	collect(): string[] {
		const settings = this.settings();
		const patterns: string[] = [];
		for (const { group, box } of this.standard) if (box.checked) patterns.push(...fileTypeGlobs(settings, group));
		for (const box of this.customSlot.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) {
			if (box.checked && box.dataset.group) patterns.push(...fileTypeGlobs(settings, box.dataset.group));
		}
		patterns.push(...splitPatterns(this.customInput.value));
		return patterns;
	}

	set hidden(hidden: boolean) {
		this.fieldset.hidden = hidden;
	}
}

function checkbox(text: string): [HTMLLabelElement, HTMLInputElement] {
	const label = document.createElement("label");
	label.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer";
	const box = document.createElement("input");
	box.type = "checkbox";
	box.style.cssText = "margin:0;width:13px;height:13px";
	label.append(box, document.createTextNode(text));
	return [label, box];
}

let filter: ExcludeFilter | null = null;

/** OpAnswer is what the op-confirm dialog was answered with: "do" or "queue" with the excludes, or null (cancelled). */
export interface OpAnswer {
	action: "do" | "queue" | null;
	excludes: string[];
}

/**
 * confirmOp asks before a copy, move or delete: "Copy "a.txt" to /dest?",
 * with the Exclude filter (not for a delete), and the Queue button.
 */
export function confirmOp(verb: "copy" | "move" | "delete" | "trash", what: string, destination: string, settings: () => Readonly<Record<string, string>>): Promise<OpAnswer> {
	const dialog = element<HTMLDialogElement>("op-confirm-dialog");
	const body = element("op-confirm-body");
	const ok = element<HTMLButtonElement>("op-confirm-do");
	const queue = element<HTMLButtonElement>("op-confirm-queue");
	const cancel = element<HTMLButtonElement>("op-confirm-cancel");
	filter ??= new ExcludeFilter(element("op-confirm-filter"), settings);
	const Verb = verb.charAt(0).toUpperCase() + verb.slice(1);
	const said = say(destination ? "opConfirm.transfer" : verb === "trash" ? "opConfirm.trash" : "opConfirm.deleteForGood", { Verb, what, destination });
	body.textContent = said.text;
	ok.textContent = said.buttons["opConfirm.ok"]!;
	queue.textContent = said.buttons["opConfirm.queue"]!;
	filter.reset();
	filter.hidden = verb === "delete" || verb === "trash";
	const used = filter;
	return new Promise((resolve) => {
		let answer: OpAnswer["action"] = null;
		const finish = (action: OpAnswer["action"]) => {
			answer = action;
			dialog.close();
		};
		const done = () => {
			dialog.removeEventListener("close", done);
			ok.onclick = queue.onclick = cancel.onclick = null;
			resolve({ action: answer, excludes: answer ? used.collect() : [] });
		};
		dialog.addEventListener("close", done);
		ok.onclick = () => finish("do");
		queue.onclick = () => finish("queue");
		cancel.onclick = () => finish(null);
		dialog.showModal();
		// a delete's keys start on Cancel (said.default: R211), a copy's or move's on {Verb}
		setTimeout(() => (said.default === "opConfirm.cancel" ? cancel : ok).focus(), 0);
	});
}

/** DropAnswer is how dropped entries go: copied or moved, now or queued; null when cancelled. */
export type DropAnswer = "copy" | "move" | "queue-copy" | "queue-move" | null;

/** confirmDrop asks how entries dropped on a pane go into its folder. */
export function confirmDrop(message: string): Promise<DropAnswer> {
	const dialog = element<HTMLDialogElement>("drop-op-dialog");
	element("drop-op-body").textContent = message;
	const buttons: [string, DropAnswer][] = [
		["drop-op-copy", "copy"],
		["drop-op-move", "move"],
		["drop-op-queue-copy", "queue-copy"],
		["drop-op-queue-move", "queue-move"],
		["drop-op-cancel", null],
	];
	return new Promise((resolve) => {
		let answer: DropAnswer = null;
		const done = () => {
			dialog.removeEventListener("close", done);
			for (const [id] of buttons) element<HTMLButtonElement>(id).onclick = null;
			resolve(answer);
		};
		dialog.addEventListener("close", done);
		for (const [id, value] of buttons) {
			element<HTMLButtonElement>(id).onclick = () => {
				answer = value;
				dialog.close();
			};
		}
		dialog.showModal();
		setTimeout(() => element<HTMLButtonElement>("drop-op-copy").focus(), 0);
	});
}
