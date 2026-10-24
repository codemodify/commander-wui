// Formatting for people: sizes, rates, times, durations, and the
// conflict question's two-column table. No DOM here.

import type { Conflict, Entry } from "../commanderapi.ts";

/** humanSize writes a byte count as the old UI did: "512 B", "1.5 KB", "3.0 GB". */
export function humanSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const units = ["K", "M", "G", "T"];
	let unit = -1;
	let n = bytes;
	do {
		n /= 1024;
		unit++;
	} while (n >= 1024 && unit < units.length - 1);
	return `${n.toFixed(1)} ${units[unit]}B`;
}

/** rate writes bytes a second: "1.5 MB/s"; empty when nothing moves. */
export function rate(bytesPerSecond: number): string {
	return bytesPerSecond > 0 ? `${humanSize(bytesPerSecond)}/s` : "";
}

/** duration writes seconds left: "45s", "3m 05s", "1h 02m"; empty when unknown. */
export function duration(seconds: number | undefined): string {
	if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
	const s = Math.round(seconds);
	if (s < 60) return `${s}s`;
	const two = (n: number) => String(n).padStart(2, "0");
	if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`;
	return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`;
}

/** percent is done of total, 0 to 100, rounded; 0 when the total is unknown. */
export function percent(done: number, total: number): number {
	if (!(total > 0)) return 0;
	return Math.max(0, Math.min(100, Math.round((100 * done) / total)));
}

/** shortTime writes a time as "YYYY-MM-DD HH:MM" in the page's time zone, "—" when there is none. */
export function shortTime(iso: string | undefined): string {
	if (!iso) return "—";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1) return "—";
	const two = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** pad right-pads text with spaces to width. */
export function pad(text: string, width: number): string {
	return text.length >= width ? text : text + " ".repeat(width - text.length);
}

/** baseName is the last element of a slash-separated path. */
export function baseName(path: string): string {
	const trimmed = path.replace(/\/+$/, "");
	const index = trimmed.lastIndexOf("/");
	return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/** conflictText is the overwrite question's body: the name, then the two entries side by side. */
export function conflictText(conflict: Conflict): string {
	const name = baseName(conflict.path) || conflict.existing.name || conflict.from.name;
	const rows: [string, (entry: Entry) => string][] = [
		["Size", (entry) => humanSize(entry.size ?? 0)],
		["Created", (entry) => shortTime(entry.created)],
		["Modified", (entry) => shortTime(entry.modified)],
	];
	const labelWidth = 10;
	const columnWidth = 22;
	const header = `"${name}" already exists.\n\n${pad("", labelWidth)}${pad("Existing", columnWidth)}Incoming\n`;
	const table = rows
		.map(([label, cell]) => pad(label + ":", labelWidth) + pad(cell(conflict.existing), columnWidth) + cell(conflict.from))
		.join("\n");
	return header + table;
}
