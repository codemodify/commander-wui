// How the panes write sizes, times, permissions and tab titles. No DOM.

import type { Tab } from "../commanderapi.ts";
import { base } from "../places.ts";

/** humanSize writes a byte count as the old UI did: "512 B", "1.2 KB", "3.4 MB". */
export function humanSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
	const units = ["K", "M", "G", "T", "P"];
	let n = bytes;
	let unit = -1;
	do {
		n /= 1024;
		unit++;
	} while (n >= 1024 && unit < units.length - 1);
	return `${n.toFixed(1)} ${units[unit]}B`;
}

/** formatTime writes an RFC 3339 time as "YYYY-MM-DD HH:MM" in the page's time zone; "" when there is none. */
export function formatTime(iso: string | undefined | null): string {
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** formatPermissions writes permission bits as ls does, with the octal value: "0755 (rwxr-xr-x)". */
export function formatPermissions(mode: number): string {
	const perm = mode & 0o7777;
	const octal = perm.toString(8).padStart(4, "0");
	const triads: [number, number, string, string][] = [
		[(perm >> 6) & 7, perm & 0o4000, "s", "S"],
		[(perm >> 3) & 7, perm & 0o2000, "s", "S"],
		[perm & 7, perm & 0o1000, "t", "T"],
	];
	let rwx = "";
	for (const [bits, special, on, off] of triads) {
		rwx += bits & 4 ? "r" : "-";
		rwx += bits & 2 ? "w" : "-";
		if (special) rwx += bits & 1 ? on : off;
		else rwx += bits & 1 ? "x" : "-";
	}
	return `${octal} (${rwx})`;
}

/** lastSegment is the last name of a path or display ("sftp://web1/srv" → "srv", "/" → "/"). */
export function lastSegment(text: string): string {
	const trimmed = text.replace(/\/+$/, "");
	if (trimmed === "") return text === "" ? "" : "/";
	const index = trimmed.lastIndexOf("/");
	const last = index < 0 ? trimmed : trimmed.slice(index + 1);
	return last === "" ? trimmed : last;
}

/** tabTitle is what a tab's label says: the title a person gave it, else its folder's last name (a terminal: its title). */
export function tabTitle(tab: Tab): string {
	if (tab.title) return tab.title;
	if (tab.kind === "terminal") return tab.display || "terminal";
	if (tab.display) return lastSegment(tab.display);
	return base(tab.place) || "(tab)";
}

/** label names entries in a message: one by its name in quotes, more by their count. */
export function label(names: string[]): string {
	return names.length === 1 ? `"${names[0]}"` : `${names.length} items`;
}
