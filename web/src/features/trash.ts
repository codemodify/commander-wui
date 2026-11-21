// The trash (the owner, 2026-11-21): the desktop's own trash on the
// daemon's machine (goframework desktop-trash, through Files.TrashList,
// TrashRestore, TrashRemove, TrashEmpty), opened by Ctrl+Shift+F then B:
// its items (name, where it was, when it was moved in, size), each with
// Restore and Remove for good, Empty the trash at the bottom. Where the
// system lets none be listed nor emptied (macOS), the note says so, the
// list is empty and Empty is dimmed. Removing an item and emptying ask
// first, Cancel the default.

import type { App } from "../app.ts";
import type { TrashItem, TrashListing } from "../commanderapi.ts";
import { ask, tell } from "../dialogs.ts";
import { byId, make, messageOf, uiButton } from "./dom.ts";
import { formatTime, humanSize } from "../panes/format.ts";
import { lists, rowButtons } from "../uitable.ts";

/** initTrash sets showTrash. */
export function initTrash(app: App): void {
	const dialog = byId<HTMLDialogElement>("trash-dialog");
	const body = byId("trash-body");
	const note = byId("trash-note");
	const empty = byId<HTMLButtonElement>("trash-empty");
	let listing: TrashListing | null = null;

	const failed = (what: string, error: unknown) => tell("info.trashFailed", { what, error: messageOf(error) });

	const line = (text: string, style = "") => make("div", { text, style: "color:var(--fg-dim);font-size:calc(12px * var(--text-scale));padding:12px;text-align:center;" + style });

	const row = (item: TrashItem) => {
		const kind = make("span", { style: "display:inline-flex;width:18px;justify-content:center" });
		kind.innerHTML = `<svg class="glyph"><use href="#${item.folder ? "icon-folder" : "icon-file"}"/></svg>`;
		const cell = (text: string, style: string) => make("span", { text, title: text, style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" + style });
		const parts: Record<string, HTMLElement> = {
			"trash.restore": uiButton("trash.restore", () => void restore(item)),
			"trash.remove": uiButton("trash.remove", () => void remove(item)),
		};
		const shown = make("div", { className: "trash-row", style: "display:flex;align-items:center;gap:8px;padding:3px 6px;font-size:calc(12px * var(--text-scale))" },
			kind,
			cell(item.name, "flex:0 1 auto;min-width:80px;font-weight:600"),
			cell(item.location, "flex:1 1 auto;color:var(--fg-dim)"),
			cell(formatTime(item.deleted), "flex:0 0 auto;color:var(--fg-dim)"),
			cell(item.folder ? "" : humanSize(item.size ?? 0), "flex:0 0 auto;min-width:56px;text-align:right;color:var(--fg-dim)"),
			...rowButtons("trash.items").map((ids) => parts[ids[0]!]!));
		shown.dataset.name = item.name;
		return shown;
	};

	const paint = () => {
		note.hidden = !listing?.unsupported;
		note.textContent = listing?.unsupported ?? "";
		const items = listing?.items ?? [];
		empty.disabled = !listing || !!listing.unsupported || items.length === 0;
		if (!listing) {
			body.replaceChildren(line(lists["trash.items"].loading));
		} else if (items.length === 0) {
			body.replaceChildren(line(listing.unsupported ? "" : lists["trash.items"].empty));
		} else {
			body.replaceChildren(...items.map(row));
		}
	};

	const load = async () => {
		listing = null;
		paint();
		try {
			listing = await app.api.files.TrashList();
		} catch (error) {
			listing = { items: [] };
			await failed("list the trash", error);
		}
		paint();
	};

	const restore = async (item: TrashItem) => {
		try {
			await app.api.files.TrashRestore(item);
		} catch (error) {
			await failed("restore " + item.name, error);
		}
		await load();
	};

	const remove = async (item: TrashItem) => {
		if (!(await ask("confirm.removeTrash", { name: `"${item.name}"` }))) return;
		try {
			await app.api.files.TrashRemove(item);
		} catch (error) {
			await failed("remove " + item.name, error);
		}
		await load();
	};

	empty.onclick = async () => {
		if (!(await ask("confirm.emptyTrash"))) return;
		try {
			await app.api.files.TrashEmpty();
		} catch (error) {
			await failed("empty the trash", error);
		}
		await load();
	};
	byId("trash-close").onclick = () => dialog.close();
	dialog.querySelector<HTMLElement>(".dlg-x")!.onclick = () => dialog.close();

	app.hooks.showTrash = () => {
		if (!dialog.open) dialog.showModal();
		void load();
		setTimeout(() => byId("trash-close").focus(), 0);
	};
}
