// fixture makes the sample home every scenario starts from: folders,
// files, a zip holding a zip, a hidden file, a link. Its names are the
// ones contract/scenarios/*.json use; keep them in step.
//
// usage: node contract/fixture.ts <folder>   (the folder is made; it must not exist)

import { mkdirSync, existsSync, symlinkSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";

/** zip makes a zip archive of files stored as they are (no compression): name → content. */
export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
	const encoder = new TextEncoder();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	// 2026-01-02 03:04:00 in MS-DOS time
	const time = (3 << 11) | (4 << 5);
	const date = ((2026 - 1980) << 9) | (1 << 5) | 2;
	for (const [name, content] of Object.entries(files)) {
		const data = typeof content === "string" ? encoder.encode(content) : content;
		const path = encoder.encode(name);
		const crc = crc32(data) >>> 0;
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(10, time, true);
		local.setUint16(12, date, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, data.length, true);
		local.setUint32(22, data.length, true);
		local.setUint16(26, path.length, true);
		locals.push(new Uint8Array(local.buffer), path, data);
		const central = new DataView(new ArrayBuffer(46));
		central.setUint32(0, 0x02014b50, true);
		central.setUint16(4, 20, true);
		central.setUint16(6, 20, true);
		central.setUint16(12, time, true);
		central.setUint16(14, date, true);
		central.setUint32(16, crc, true);
		central.setUint32(20, data.length, true);
		central.setUint32(24, data.length, true);
		central.setUint16(28, path.length, true);
		central.setUint32(42, offset, true);
		centrals.push(new Uint8Array(central.buffer), path);
		offset += 30 + path.length + data.length;
	}
	const size = centrals.reduce((sum, part) => sum + part.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, Object.keys(files).length, true);
	end.setUint16(10, Object.keys(files).length, true);
	end.setUint32(12, size, true);
	end.setUint32(16, offset, true);
	const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** pixel is a 1×1 PNG. */
const pixel = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

/** makeHome writes the sample home into folder. */
export function makeHome(folder: string): void {
	if (existsSync(folder)) throw new Error(`fixture: ${folder} exists`);
	const file = (path: string, content: string | Uint8Array) => {
		mkdirSync(join(folder, path, ".."), { recursive: true });
		writeFileSync(join(folder, path), content);
	};
	mkdirSync(folder, { recursive: true });
	for (const dir of ["docs/notes", "photos", "code/src", "empty", "with space"]) mkdirSync(join(folder, dir), { recursive: true });
	file("hello.txt", "hello world\n");
	file("docs/readme.md", "# Readme\n\nSome *markdown* with `code` and a [link](https://example.com).\n\n- one\n- two\n");
	file("docs/notes/todo.txt", "plain text\nsecond line\n");
	// a big text (50 000 lines, 4.5 MB: more than the 4 MiB the viewer once read whole), for the quick viewer's paging, search and go to
	file("docs/big.txt", Array.from({ length: 50000 }, (_, i) => `line ${i + 1}: the quick brown fox jumps over the lazy dog, then naps in the sun until evening\n`).join(""));
	file("photos/pixel.png", pixel);
	for (let i = 1; i <= 40; i++) file(`code/src/file${String(i).padStart(3, "0")}.go`, `package src\n\n// file ${i}\n`);
	file("with space/a file.txt", "a file in a folder with a space\n");
	file(".hidden-file", ".hidden\n");
	file("archive.zip", zip({
		"inside/a.txt": "inside a\n",
		"b.txt": "inside b\n",
		"nested.zip": zip({ "deep.txt": "deep inside\n" }),
	}));
	symlinkSync("docs", join(folder, "link-to-docs"));
	// one time for every file, so that sorting by time is the same each run
	const when = new Date("2026-01-02T03:04:05Z");
	const touch = (path: string) => utimesSync(join(folder, path), when, when);
	for (const path of ["hello.txt", "docs/readme.md", "docs/big.txt", "docs/notes/todo.txt", "photos/pixel.png", "with space/a file.txt", ".hidden-file", "archive.zip"]) touch(path);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
	const folder = process.argv[2];
	if (!folder) {
		console.error("usage: node contract/fixture.ts <folder>");
		process.exit(2);
	}
	makeHome(folder);
}
