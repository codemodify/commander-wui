// Places: where entries are, as the daemon names them (commanderapi.Place),
// and the small things done with them on the page.

import type { Place } from "./commanderapi.ts";

/** key is a place as one string, for maps and sets. */
export function key(place: Place): string {
	return JSON.stringify([place.connection ?? "", place.archive ?? "", place.path, ...(place.outer ?? [])]);
}

/** same tells whether two places are one. */
export function same(a: Place | null | undefined, b: Place | null | undefined): boolean {
	if (!a || !b) return a === b;
	const outerA = a.outer ?? [], outerB = b.outer ?? [];
	return (a.connection ?? "") === (b.connection ?? "") && (a.archive ?? "") === (b.archive ?? "") && a.path === b.path &&
		outerA.length === outerB.length && outerA.every((archive, i) => archive === outerB[i]);
}

/** archiveFile is the place of the archive file a place is inside: on its connection, or inside the archive holding it;
 * a place outside any archive is its own. It mirrors commanderapi's Place.ArchiveFile. */
export function archiveFile(place: Place): Place {
	if (!place.archive) return place;
	const outer = place.outer ?? [];
	if (outer.length === 0) return { connection: place.connection, path: place.archive };
	return outer.length === 1
		? { connection: place.connection, path: place.archive, archive: outer[0] }
		: { connection: place.connection, path: place.archive, archive: outer[outer.length - 1], outer: outer.slice(0, -1) };
}

/** archiveRoot is the root of the archive file a place names, opened as a folder: on the disk, on a connection or
 * inside another archive. It mirrors commanderapi's Place.ArchiveRoot. */
export function archiveRoot(place: Place): Place {
	if (!place.archive) return { connection: place.connection, archive: place.path, path: "" };
	return { connection: place.connection, archive: place.path, path: "", outer: [...(place.outer ?? []), place.archive] };
}

/** archivePath writes a place inside an archive as the daemon does, without its connection's location:
 * "<archive>!/<path>", "<outer>!/<archive>!/<path>" inside another; any other place is its path. */
export function archivePath(place: Place): string {
	if (!place.archive) return place.path;
	const [first, ...next] = [...(place.outer ?? []), place.archive];
	let inner = place.path.replace(/^\/+|\/+$/g, "");
	if (inner === ".") inner = "";
	return [first, ...next.map((archive) => archive.replace(/^\/+|\/+$/g, "")), inner].join("!/");
}

/** child is the place of name inside folder. */
export function child(folder: Place, name: string): Place {
	const path = folder.path === "" ? name : folder.path.endsWith("/") ? folder.path + name : folder.path + "/" + name;
	return folder.outer ? { ...folder, outer: [...folder.outer], path } : { ...folder, path };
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
		// an archive's root: up is the folder holding the archive file, which may be inside another archive
		const file = archiveFile(place);
		file.path = file.path.replace(/\/+$/, "");
		return parent(file) ?? { ...file, path: "" };
	}
	if (trimmed === "" || trimmed === "." || isVolume(trimmed) || isShareRoot(trimmed)) return null;
	const share = shareOf(trimmed);
	if (share) {
		// "//server/share/docs": cut by hand, a share's root keeping its "/"
		const up = trimmed.slice(0, trimmed.lastIndexOf("/"));
		return { ...within(place), path: up === share ? up + "/" : up };
	}
	let up = dirname(trimmed);
	if (up === "." && !trimmed.startsWith("/")) up = "";
	if (isVolume(up)) up += "/";
	return { ...within(place), path: up };
}

/** within is a place's connection and archives, the archives copied (a later change to one leaves the other). */
function within(place: Place): Omit<Place, "path"> {
	if (!place.archive) return { connection: place.connection, archive: place.archive };
	return place.outer?.length ? { connection: place.connection, archive: place.archive, outer: [...place.outer] } : { connection: place.connection, archive: place.archive };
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
