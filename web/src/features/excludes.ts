// The Exclude filter of the sync and download dialogs, as the old UI's:
// a checkbox for each file-type group (built-in and custom, from the
// settings) and a Custom field of patterns; collect() gives the globs.

import { customGroups, globs, groupLabel, groups, splitPatterns } from "./filetypes.ts";
import { make } from "./dom.ts";

export interface ExcludeFilter {
	/** reset unchecks the groups, shows the custom groups the settings hold now, and puts patterns in Custom. */
	reset(patterns: readonly string[]): void;
	/** collect is the globs: the checked groups' and the custom ones. */
	collect(): string[];
}

/** excludeFilter fills container with the filter, the groups' lists read from settings(). */
export function excludeFilter(container: HTMLElement, settings: () => Readonly<Record<string, string>>): ExcludeFilter {
	const fieldset = make("fieldset", { style: "margin:12px 0 0 0;padding:6px 10px 8px 10px;border:1px solid var(--border-subtle);border-radius:4px;font-size:calc(11px * var(--text-scale));color:var(--fg-dim)" });
	fieldset.appendChild(make("legend", { text: "Exclude", style: "padding:0 6px;font-size:calc(11px * var(--text-scale));color:var(--fg-dim)" }));
	const row = make("div", { style: "display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center" });
	const boxes: { group: string; box: HTMLInputElement }[] = [];
	const checkbox = (group: string): HTMLLabelElement => {
		const box = make("input", { style: "margin:0;width:13px;height:13px" });
		box.type = "checkbox";
		boxes.push({ group, box });
		return make("label", { style: "display:inline-flex;align-items:center;gap:4px;cursor:pointer" }, box, groupLabel(group));
	};
	for (const [group] of groups) row.appendChild(checkbox(group));
	const customSlot = make("span", { style: "display:contents" });
	row.appendChild(customSlot);
	const custom = make("input", {
		style: "flex:1 1 0;min-width:0;width:auto;background:var(--input-bg);color:var(--fg);border:1px solid var(--border-subtle);border-radius:3px;padding:3px 6px;font:inherit;font-size:calc(11px * var(--text-scale));outline:none",
	});
	custom.type = "text";
	custom.placeholder = "*.iso, *.tmp, build";
	fieldset.append(row, make("div", { style: "display:flex;align-items:center;gap:6px;margin-top:8px" }, make("label", { text: "Custom:", style: "white-space:nowrap" }), custom));
	container.replaceChildren(fieldset);
	const builtIn = boxes.length;
	return {
		reset(patterns) {
			boxes.splice(builtIn);
			for (const { box } of boxes) box.checked = false;
			customSlot.replaceChildren(...customGroups(settings()).map(checkbox));
			custom.value = patterns.join(", ");
		},
		collect() {
			const result: string[] = [];
			for (const { group, box } of boxes) if (box.checked) result.push(...globs(settings(), group));
			result.push(...splitPatterns(custom.value));
			return result;
		},
	};
}
