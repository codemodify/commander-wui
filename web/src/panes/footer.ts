// The footer's shortcut buttons: F1–F8 on the left, F9 (Ops Q) and F10
// (Sync Jobs) on the right, each of those two with a dot (.sb-dot) the
// jobs' part lights while jobs or pairings run.

export type Shortcut = [key: string, label: string, run: () => void];

/** buildFooter puts the shortcuts' buttons in the footer. */
export function buildFooter(shortcuts: Shortcut[]): void {
	const left: HTMLElement[] = [];
	const right: HTMLElement[] = [];
	for (const [key, text, run] of shortcuts) {
		const button = document.createElement("button");
		button.type = "button";
		button.dataset.key = key;
		const side = key === "F9" || key === "F10";
		if (side) {
			const dot = document.createElement("span");
			dot.className = "sb-dot";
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
