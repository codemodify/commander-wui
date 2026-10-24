// A folder's entries as a pane holds them: the listing as it streams in,
// and the rows shown, sorted, filtered and without hidden entries as the
// tab asks. No DOM.

import type { Entry, ListingUpdate, Sort } from "../commanderapi.ts";

/** Item is an entry with what sorting and filtering need, worked out once. */
export interface Item {
	entry: Entry;
	/** key names the item in the pane: its name, or its path from the searched folder for a search's result. */
	key: string;
	lower: string;
	folder: boolean;
	hidden: boolean;
	modified: number;
	/** parent marks the ".." row. */
	parent?: boolean;
	/** found marks a search's result: key is then a path. */
	found?: boolean;
}

/** isFolder tells an entry that opens as a folder: a folder, or a link to one. */
export function isFolder(entry: Entry): boolean {
	return entry.kind === "folder" || (entry.kind === "link" && entry.targetKind === "folder");
}

/** itemOf makes an entry an Item, named by key (its name by default). */
export function itemOf(entry: Entry, key = entry.name, found = false): Item {
	const modified = entry.modified ? Date.parse(entry.modified) : 0;
	return {
		entry,
		key,
		lower: entry.name.toLocaleLowerCase(),
		folder: isFolder(entry),
		hidden: !!entry.hidden || entry.name.startsWith("."),
		modified: Number.isNaN(modified) ? 0 : modified,
		found: found || undefined,
	};
}

/** parentItem is the ".." row. */
export function parentItem(): Item {
	return { entry: { name: "..", kind: "folder" }, key: "..", lower: "..", folder: true, hidden: false, modified: 0, parent: true };
}

/** Listing holds a folder's entries as Files.Listing streams them. */
export class Listing {
	items = new Map<string, Item>();
	complete = false;
	display = "";
	readOnly = false;
	/** error is why the folder could not be listed, "" when it could. */
	error = "";
	/** started tells whether the stream has sent anything since it (re)started. */
	started = false;
	/** version counts the changes, so a pane arranges its rows again only when they changed. */
	version = 0;

	/** apply takes one step of the stream. */
	apply(update: ListingUpdate): void {
		this.version++;
		if (update.reset) {
			this.items.clear();
			this.complete = false;
			this.started = true;
			this.error = "";
		}
		if (update.display) this.display = update.display;
		if (update.reset || update.readOnly !== undefined) this.readOnly = !!update.readOnly;
		for (const name of update.removed ?? []) this.items.delete(name);
		for (const entry of update.entries ?? []) this.items.set(entry.name, itemOf(entry));
		if (update.complete) this.complete = true;
	}
}

export interface ArrangeOptions {
	sort: Sort;
	showHidden: boolean;
	/** filter keeps the items whose names hold it, case aside; "" keeps all. */
	filter: string;
	/** sizes are folders' sizes computed so far, by key, which the size column sorts them by. */
	sizes?: ReadonlyMap<string, number | null>;
	/** parent puts the ".." row first. */
	parent?: boolean;
}

/** arrange makes the rows a pane shows: folders first, then by the tab's sort, hidden and filtered items left out. */
export function arrange(items: Iterable<Item>, options: ArrangeOptions): Item[] {
	const filter = options.filter.toLocaleLowerCase();
	const rows: Item[] = [];
	for (const item of items) {
		if (!options.showHidden && item.hidden) continue;
		if (filter && !item.lower.includes(filter)) continue;
		rows.push(item);
	}
	const compare = comparer(options.sort, options.sizes);
	rows.sort(compare);
	if (options.parent) rows.unshift(parentItem());
	return rows;
}

/** comparer orders items as the old UI did: folders above files whatever the column, then by the column, then by name. */
export function comparer(sort: Sort, sizes?: ReadonlyMap<string, number | null>): (a: Item, b: Item) => number {
	const direction = sort.descending ? -1 : 1;
	const column = sort.column || "name";
	const size = (item: Item): number => {
		// a folder's own size says nothing of what it holds: its computed size, else none
		if (item.folder) return sizes?.get(item.key) ?? 0;
		return item.entry.size ?? 0;
	};
	return (a, b) => {
		if (a.folder !== b.folder) return a.folder ? -1 : 1;
		let order = 0;
		switch (column) {
			case "size":
				order = size(a) - size(b);
				break;
			case "mtime":
				order = a.modified - b.modified;
				break;
			default:
				order = a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0;
		}
		if (order !== 0) return order * direction;
		// by name, the same either way, so the order stays put as rows change
		if (a.lower !== b.lower) return a.lower < b.lower ? -1 : 1;
		return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
	};
}
