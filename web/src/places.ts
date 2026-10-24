// Places: where entries are, as the daemon names them (commanderapi.Place),
// and the small things done with them on the page.

import type { Place } from "./commanderapi.ts";

/** key is a place as one string, for maps and sets. */
export function key(place: Place): string {
	return JSON.stringify([place.connection ?? "", place.archive ?? "", place.path]);
}

/** same tells whether two places are one. */
export function same(a: Place | null | undefined, b: Place | null | undefined): boolean {
	if (!a || !b) return a === b;
	return (a.connection ?? "") === (b.connection ?? "") && (a.archive ?? "") === (b.archive ?? "") && a.path === b.path;
}

/** child is the place of name inside folder. */
export function child(folder: Place, name: string): Place {
	const path = folder.path === "" ? name : folder.path.endsWith("/") ? folder.path + name : folder.path + "/" + name;
	return { ...folder, path };
}

/** base is the last element of a place's path (an archive's root: the archive's name). */
export function base(place: Place): string {
	const path = place.path.replace(/\/+$/, "");
	if (path === "" && place.archive) return place.archive.replace(/\/+$/, "").split("/").pop() ?? place.archive;
	const last = path.split("/").pop();
	return last === undefined || last === "" ? path || "/" : last;
}

/** parent is the folder holding place, or null at a root; it mirrors the daemon's workspace.Parent. */
export function parent(place: Place): Place | null {
	const trimmed = place.path.replace(/\/+$/, "");
	if (place.archive && (trimmed === "" || trimmed === ".")) {
		return { connection: place.connection, path: dirname(place.archive) };
	}
	if (trimmed === "" || trimmed === "." || isVolume(trimmed) || isShareRoot(trimmed)) return null;
	const share = shareOf(trimmed);
	if (share) {
		// "//server/share/docs": cut by hand, a share's root keeping its "/"
		const up = trimmed.slice(0, trimmed.lastIndexOf("/"));
		return { connection: place.connection, archive: place.archive, path: up === share ? up + "/" : up };
	}
	let up = dirname(trimmed);
	if (up === "." && !trimmed.startsWith("/")) up = "";
	if (isVolume(up)) up += "/";
	return { connection: place.connection, archive: place.archive, path: up };
}

function dirname(path: string): string {
	const index = path.lastIndexOf("/");
	if (index < 0) return ".";
	if (index === 0) return "/";
	return path.slice(0, index);
}

function isVolume(path: string): boolean {
	return path.length === 2 && path[1] === ":";
}

/** shareOf returns a Windows network path's share ("//server/share" of "//server/share/docs"). */
function shareOf(path: string): string | null {
	if (!path.startsWith("//") || path.startsWith("///")) return null;
	const parts = path.slice(2).split("/");
	if (parts.length < 2 || parts[0] === "" || parts[1] === "") return null;
	return "//" + parts[0] + "/" + parts[1];
}

function isShareRoot(path: string): boolean {
	const share = shareOf(path);
	if (share) return share === path;
	return path.startsWith("//") && !path.slice(2).includes("/");
}

/** onDisk tells whether a place is on the daemon's own disk (not a connection's, not in an archive). */
export function onDisk(place: Place): boolean {
	return !place.connection && !place.archive;
}
