// The footer's shortcut buttons: F1–F8 on the left, F9 (Ops Q) and F10
// (Sync Jobs) on the right, each of those two with a dot (.sb-dot) the
// jobs' part lights while jobs or pairings run.

import { footer, type FooterID } from "../uitable.ts";

/** paintFooterWords shows the footer's words where they follow a condition (F8: Trash, or Delete where deleteForGood holds). */
export function paintFooterWords(holds: (condition: string) => boolean): void {
	for (const { id, key, label, labelWhen } of footer) {
		if (!labelWhen) continue;
		const condition = Object.keys(labelWhen).find(holds);
		const text = condition ? labelWhen[condition]! : label;
		const button = document.querySelector<HTMLElement>(`#shortcut-bar [data-ui="${id}"], #shortcut-bar-right [data-ui="${id}"]`);
		const shown = button?.querySelector<HTMLElement>(".sc-label");
		if (!button || !shown || shown.textContent === text) continue;
		shown.textContent = text;
		button.title = `${key} — ${text}`;
	}
}

/** buildFooter puts the footer's buttons (uitable.ts's footer) in it, each running what runs gives it. */
export function buildFooter(runs: Record<FooterID, () => void>): void {
	const left: HTMLElement[] = [];
	const right: HTMLElement[] = [];
	for (const { id, key, label: text } of footer) {
		const run = runs[id];
		const button = document.createElement("button");
		button.type = "button";
		button.dataset.key = key;
		button.dataset.ui = id;
		const side = key === "F9" || key === "F10";
		if (side) {
			const dot = document.createElement("span");
			dot.className = "sb-dot";
			dot.dataset.ui = key === "F9" ? "footer.opsDot" : "footer.syncDot";
			button.appendChild(dot);
		}
		button.appendChild(Object.assign(document.createElement("b"), { textContent: key }));
		button.appendChild(Object.assign(document.createElement("span"), { className: "sc-label", textContent: text }));
		button.title = `${key} — ${text}`;
		button.addEventListener("click", () => run());
		(side ? right : left).push(button);
	}
	document.getElementById("shortcut-bar")?.replaceChildren(...left);
	document.getElementById("shortcut-bar-right")?.replaceChildren(...right);
}
