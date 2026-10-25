// The stash in the header (#stash-chips): the workspace's saved places as
// chips, dragged onto a pane to copy or move them there, rows dragged in
// to stash them, × to take one out.

import type { App } from "../app.ts";
import type { Place } from "../commanderapi.ts";
import * as places from "../places.ts";
import { PathsType, SourceType } from "./chrome.ts";
import { glyph } from "./menu.ts";
import { apply } from "./shared.ts";
import { buttons } from "../uitable.ts";

export class Stash {
	private chips = document.getElementById("stash-chips")!;
	/** folders tells which stashed places are folders, as Files.Stat said. */
	private folders = new Map<string, boolean>();

	constructor(private app: App) {
		const chips = this.chips;
		chips.addEventListener("dragover", (event) => {
			const types = event.dataTransfer?.types ?? [];
			if (!types.includes(PathsType) || types.includes("application/x-commander-stash")) return;
			event.preventDefault();
			event.dataTransfer!.dropEffect = "copy";
			chips.classList.add("drop-hover");
		});
		chips.addEventListener("dragleave", () => chips.classList.remove("drop-hover"));
		chips.addEventListener("drop", (event) => {
			chips.classList.remove("drop-hover");
			const raw = event.dataTransfer?.getData(PathsType);
			if (!raw || event.dataTransfer?.getData(SourceType) === "stash") return;
			event.preventDefault();
			try {
				const dropped = JSON.parse(raw) as Place[];
				if (Array.isArray(dropped) && dropped.length) void apply(this.app, "Stash", { addStash: dropped });
			} catch {
				// not ours
			}
		});
	}

	render(): void {
		const stash = this.app.workspace.state?.stash ?? [];
		if (stash.length === 0) {
			this.chips.replaceChildren(Object.assign(document.createElement("span"), { className: "empty", textContent: "drop files/folders here…" }));
			return;
		}
		this.chips.replaceChildren(...stash.map((place) => this.chip(place)));
	}

	private chip(place: Place): HTMLElement {
		const key = places.key(place);
		const folder = this.folders.get(key);
		const chip = document.createElement("span");
		chip.className = "chip" + (folder ? " dir" : "");
		chip.draggable = true;
		chip.title = place.archive ? places.archivePath(place) : place.connection ? `${place.connection}:/${place.path}` : place.path;
		chip.dataset.ui = "stash.chip";
		chip.appendChild(glyph(folder ? buttons["stash.chip"].iconWhen.folder : buttons["stash.chip"].icon));
		chip.appendChild(Object.assign(document.createElement("span"), { textContent: places.base(place) }));
		const remove = Object.assign(document.createElement("span"), { className: "x", textContent: buttons["stash.remove"].text, title: buttons["stash.remove"].title });
		remove.dataset.ui = "stash.remove";
		remove.addEventListener("click", (event) => {
			event.stopPropagation();
			void apply(this.app, "Stash", { removeStash: [place] });
		});
		chip.appendChild(remove);
		chip.addEventListener("dragstart", (event) => {
			if (!event.dataTransfer) return;
			event.dataTransfer.setData(PathsType, JSON.stringify([place]));
			event.dataTransfer.setData(SourceType, "stash");
			event.dataTransfer.setData("application/x-commander-stash", "1");
			event.dataTransfer.effectAllowed = "copyMove";
		});
		if (folder === undefined) {
			// once per place: whether it is a folder, for its icon
			this.folders.set(key, false);
			this.app.api.files.Stat(place).then((entry) => {
				if (entry.kind === "folder" || (entry.kind === "link" && entry.targetKind === "folder")) {
					this.folders.set(key, true);
					this.render();
				}
			}, () => {});
		}
		return chip;
	}
}
