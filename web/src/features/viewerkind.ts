// What the quick viewer does with a file: how it shows it, how much of it
// it reads, where its bytes are. No DOM here.

import type { Place } from "../commanderapi.ts";

/** Kind is how the quick viewer shows a file. */
export type Kind = "image" | "pdf" | "markdown" | "text";

const kinds: Record<string, Kind> = {
	".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".bmp": "image", ".ico": "image",
	".avif": "image", ".svg": "image",
	".pdf": "pdf",
	".md": "markdown", ".markdown": "markdown",
};

/** kindOf tells how a file is shown, by its name's extension; text (with binary detection) otherwise. */
export function kindOf(name: string): Kind {
	const lower = name.toLowerCase();
	const dot = lower.lastIndexOf(".");
	if (dot < 0) return "text";
	return kinds[lower.slice(dot)] ?? "text";
}

/** The bytes read of a text: 4 MiB on the daemon's disk, 1 MiB elsewhere (a connection, an archive). */
export const diskLimit = 4 << 20;
export const remoteLimit = 1 << 20;

/** readLimit is how much of a file the viewer reads. */
export function readLimit(place: Place): number {
	return !place.connection && !place.archive ? diskLimit : remoteLimit;
}

/** looksBinary tells whether bytes are not text: a NUL in the first 8 KiB. */
export function looksBinary(bytes: Uint8Array): boolean {
	const n = Math.min(bytes.length, 8192);
	for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
	return false;
}

/** decodeText reads bytes as UTF-8, without a byte-order mark. */
export function decodeText(bytes: Uint8Array): string {
	const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** filesURL is where the web server serves a place's bytes. */
export function filesURL(place: Place, download = false): string {
	return `/files?place=${encodeURIComponent(JSON.stringify(place))}${download ? "&download=1" : ""}`;
}
