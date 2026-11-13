// Tests of the panes' DOM-free logic: node --test web/src/panes/*.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry, Tab } from "../commanderapi.ts";
import { arrange, itemOf, Listing } from "./entries.ts";
import { formatPermissions, formatTime, humanSize, lastSegment, tabTitle } from "./format.ts";
import { clamp, follow, inOrder, match, prune, range, selectAll, toggle, TypeSearch } from "./selection.ts";
import { archiveExtensions, customGroups, localSession, packFormats, pluginGroups, tildePath, expandHome, fileTypeGlobs, history, isArchive, moveIndex } from "./rules.ts";

const file = (name: string, size = 0, modified = "2026-01-01T00:00:00Z"): Entry => ({ name, kind: "file", size, modified });
const folder = (name: string, modified = "2026-01-01T00:00:00Z"): Entry => ({ name, kind: "folder", modified });

test("humanSize writes sizes as the old UI did", () => {
	assert.equal(humanSize(0), "0 B");
	assert.equal(humanSize(1023), "1023 B");
	assert.equal(humanSize(1024), "1.0 KB");
	assert.equal(humanSize(1536 * 1024), "1.5 MB");
	assert.equal(humanSize(5 * 1024 ** 4), "5.0 TB");
});

test("formatTime writes local minutes, nothing for the zero time", () => {
	const local = new Date(2026, 3, 21, 21, 31).toISOString();
	assert.equal(formatTime(local), "2026-04-21 21:31");
	assert.equal(formatTime(""), "");
	assert.equal(formatTime(undefined), "");
	assert.equal(formatTime("bad"), "");
});

test("formatPermissions writes ls's letters", () => {
	assert.equal(formatPermissions(0o755), "0755 (rwxr-xr-x)");
	assert.equal(formatPermissions(0o4755), "4755 (rwsr-xr-x)");
	assert.equal(formatPermissions(0o1777), "1777 (rwxrwxrwt)");
	assert.equal(formatPermissions(0o644), "0644 (rw-r--r--)");
});

test("tab titles: a person's title, else the display's last name", () => {
	const tab = (fields: Partial<Tab>): Tab => ({ id: "t", pane: "left", kind: "folder", place: { path: "/home/ana/docs" }, sort: { column: "name" }, ...fields });
	assert.equal(tabTitle(tab({ title: "work" })), "work");
	assert.equal(tabTitle(tab({ display: "~/docs" })), "docs");
	assert.equal(tabTitle(tab({ display: "/" })), "/");
	assert.equal(tabTitle(tab({})), "docs");
	assert.equal(tabTitle(tab({ kind: "terminal", display: "ssh web1" })), "ssh web1");
	assert.equal(lastSegment("sftp://web1/srv/"), "srv");
});

test("a listing takes resets, entries, removals and completion", () => {
	const listing = new Listing();
	listing.apply({ reset: true, entries: [file("a"), file("b")], display: "~/x", readOnly: true });
	assert.equal(listing.items.size, 2);
	assert.equal(listing.display, "~/x");
	assert.equal(listing.readOnly, true);
	assert.equal(listing.complete, false);
	listing.apply({ entries: [file("c")], complete: true });
	listing.apply({ removed: ["a"], entries: [file("b", 10)] });
	assert.deepEqual([...listing.items.keys()].sort(), ["b", "c"]);
	assert.equal(listing.items.get("b")!.entry.size, 10);
	assert.equal(listing.complete, true);
	listing.apply({ reset: true, entries: [file("z")] });
	assert.deepEqual([...listing.items.keys()], ["z"]);
	assert.equal(listing.complete, false);
	assert.equal(listing.readOnly, false);
});

test("arrange: folders first, then by the column, either way", () => {
	const items = [file("b.txt", 5, "2026-01-03T00:00:00Z"), folder("Zeta", "2026-01-01T00:00:00Z"), file("A.txt", 50, "2026-01-02T00:00:00Z"), folder("alpha", "2026-01-05T00:00:00Z")].map((e) => itemOf(e));
	const names = (sort: { column: string; descending?: boolean }, sizes?: Map<string, number | null>) =>
		arrange(items, { sort, showHidden: true, filter: "", sizes }).map((row) => row.key);
	assert.deepEqual(names({ column: "name" }), ["alpha", "Zeta", "A.txt", "b.txt"]);
	assert.deepEqual(names({ column: "name", descending: true }), ["Zeta", "alpha", "b.txt", "A.txt"]);
	assert.deepEqual(names({ column: "size" }), ["alpha", "Zeta", "b.txt", "A.txt"]);
	assert.deepEqual(names({ column: "size" }, new Map([["Zeta", 1], ["alpha", 9]])), ["Zeta", "alpha", "b.txt", "A.txt"]);
	assert.deepEqual(names({ column: "mtime", descending: true }), ["alpha", "Zeta", "b.txt", "A.txt"]);
});

test("arrange: hidden entries, the filter, the parent row", () => {
	const items = [file(".env"), file("notes.md"), file("Readme.MD"), { ...file("thumbs.db"), hidden: true }].map((e) => itemOf(e));
	assert.deepEqual(arrange(items, { sort: { column: "name" }, showHidden: false, filter: "" }).map((r) => r.key), ["notes.md", "Readme.MD"]);
	assert.deepEqual(arrange(items, { sort: { column: "name" }, showHidden: true, filter: ".md" }).map((r) => r.key), ["notes.md", "Readme.MD"]);
	const rows = arrange(items, { sort: { column: "name" }, showHidden: true, filter: "", parent: true });
	assert.equal(rows[0].key, "..");
	assert.equal(rows[0].parent, true);
	assert.equal(rows.length, 5);
});

test("a link to a folder sorts and opens as a folder", () => {
	const link = itemOf({ name: "docs", kind: "link", target: "x", targetKind: "folder" });
	assert.equal(link.folder, true);
	assert.equal(itemOf({ name: "f", kind: "link", targetKind: "file" }).folder, false);
});

test("selection ranges, toggles, select-all skip the parent row", () => {
	const rows = arrange(["a", "b", "c", "d"].map((n) => itemOf(file(n))), { sort: { column: "name" }, showHidden: true, filter: "", parent: true });
	assert.deepEqual(range(rows, 0, 2), ["a", "b"]);
	assert.deepEqual(range(rows, 4, 2), ["b", "c", "d"]);
	const selection = new Set<string>(["a"]);
	toggle(selection, "c");
	toggle(selection, "a");
	assert.deepEqual([...selection], ["c"]);
	assert.deepEqual([...selectAll(rows)], ["a", "b", "c", "d"]);
	assert.deepEqual(inOrder(rows, new Set(["d", "a"])), ["a", "d"]);
	const index = new Map(rows.map((row, i) => [row.key, i]));
	const stale = new Set(["a", "gone"]);
	assert.equal(prune(stale, index), true);
	assert.deepEqual([...stale], ["a"]);
	assert.equal(clamp(-3, 4), 0);
	assert.equal(clamp(9, 4), 3);
	assert.equal(clamp(2, 0), 0);
});

test("the cursor follows its entry, or the one that took its place", () => {
	const before = ["..", "a", "b", "c"];
	const index = (keys: string[]) => new Map(keys.map((key, i) => [key, i]));
	assert.equal(follow("b", before, index(["..", "x", "a", "b", "c"])), "b");
	assert.equal(follow("b", before, index(["..", "a", "c"])), "c");
	assert.equal(follow("c", before, index(["..", "a", "b"])), "b");
	assert.equal(follow("q", before, index(["..", "a"])), null);
	assert.equal(follow(null, before, index(["a"])), null);
});

test("type-to-search finds the first name with the prefix and forgets after a pause", () => {
	const rows = arrange(["alpha", "beta", "bravo"].map((n) => itemOf(file(n))), { sort: { column: "name" }, showHidden: true, filter: "", parent: true });
	assert.equal(match(rows, "B"), "beta");
	assert.equal(match(rows, "br"), "bravo");
	assert.equal(match(rows, "."), null);
	let now = 0;
	const typed = new TypeSearch(700, () => now);
	assert.equal(typed.add("b"), "b");
	now = 300;
	assert.equal(typed.add("r"), "br");
	now = 2000;
	assert.equal(typed.add("a"), "a");
});

test("file-type groups expand to patterns", () => {
	assert.ok(fileTypeGlobs({}, "video").includes("*.mkv"));
	assert.ok(fileTypeGlobs({}, "coding_folders").includes("node_modules"));
	assert.deepEqual(fileTypeGlobs({ "settings/file_types_audio": " .MP3, ogg ,," }, "audio"), ["*.mp3", "*.ogg"]);
	assert.deepEqual(fileTypeGlobs({ "settings/file_types_custom_raw": "cr2,nef" }, "raw"), ["*.cr2", "*.nef"]);
	assert.deepEqual(customGroups({ "settings/file_types_custom_groups": "raw, ,books" }), ["raw", "books"]);
});

test("archives are named by the archive sources' extensions", () => {
	const extensions = archiveExtensions([
		{ name: "disk", kind: "disk", title: "Disk" },
		{ name: "commander-plugin-fs-zip", kind: "archive", title: "Zip", extensions: [".zip", ".JAR"] },
		{ name: "commander-plugin-fs-tar", kind: "archive", title: "Tar", extensions: [".tar.gz", ".gz"] },
	]);
	assert.equal(extensions[0], ".tar.gz");
	assert.ok(isArchive("Site.TAR.GZ", extensions));
	assert.ok(isArchive("app.jar", extensions));
	assert.ok(!isArchive(".zip", extensions));
	assert.ok(!isArchive("notes.txt", extensions));
});

test("history lists back and forward steps", () => {
	const tab: Tab = {
		id: "t", pane: "left", kind: "folder", place: { path: "/c" }, sort: { column: "name" },
		history: [{ path: "/a" }, { path: "/b" }, { path: "/c" }, { path: "/d" }], historyIndex: 2,
	};
	assert.deepEqual(history(tab, "back").map((step) => step.place.path), ["/b", "/a"]);
	assert.deepEqual(history(tab, "forward").map((step) => step.index), [3]);
});

test("a tab dropped to its right in its own pane lands one lower", () => {
	assert.equal(moveIndex(true, 0, 3), 2);
	assert.equal(moveIndex(true, 3, 1), 1);
	assert.equal(moveIndex(false, 0, 3), 3);
});

test("a typed ~ is the home folder", () => {
	assert.equal(expandHome("~/docs", "/home/ana"), "/home/ana/docs");
	assert.equal(expandHome("~", "/home/ana"), "/home/ana");
	assert.equal(expandHome("/etc", "/home/ana"), "/etc");
});

test("packFormats: the archive sources' kinds written, in their order, a kind once, a label when none", () => {
	const formats = packFormats([
		{ name: "disk", kind: "disk", title: "Disk" },
		{ name: "fs-zip", kind: "archive", title: "Zip", writes: [{ extension: ".zip", label: "Zip" }] },
		{ name: "fs-sftp", kind: "remote", title: "SFTP", writes: [{ extension: ".x", label: "not an archive source" }] },
		{ name: "fs-tar", kind: "archive", title: "Tar", writes: [{ extension: ".tar", label: "Tar" }, { extension: ".tar.gz", label: "" }, { extension: ".ZIP", label: "again" }] },
		{ name: "fs-rar", kind: "archive", title: "RAR" },
	]);
	assert.deepEqual(formats, [
		{ extension: ".zip", label: "Zip" },
		{ extension: ".tar", label: "Tar" },
		{ extension: ".tar.gz", label: ".tar.gz" },
	]);
});

test("pluginGroups: by the kind each source declares, the known headings first, any other under its own; by title within", () => {
	const source = (name: string, kind: string, title: string) => ({ name, kind, title });
	const groups = pluginGroups([
		source("fs-zip", "archive", "Zip archive"), source("fs-sftp", "remote", "SFTP"), source("disk", "disk", "Disk"),
		source("fs-7z", "archive", "7z archive"), source("fs-iso", "archive", "ISO 9660 image"), source("fs-ftp", "remote", "ftp"),
		source("fs-x", "printer", "X"), source("fs-a", "camera", "A"),
	], [{ kind: "disk", title: "Disk" }, { kind: "archive", title: "Archives and images" }, { kind: "remote", title: "Network and cloud" }, { kind: "none", title: "Empty" }]);
	assert.deepEqual(groups.map((group) => [group.title, group.sources.map((one) => one.name)]), [
		["Disk", ["disk"]],
		["Archives and images", ["fs-7z", "fs-iso", "fs-zip"]],
		["Network and cloud", ["fs-ftp", "fs-sftp"]],
		["Camera", ["fs-a"]],
		["Printer", ["fs-x"]],
	]);
});

test("tildePath: a path in home from ~, one outside as it is", () => {
	assert.equal(tildePath("/home/ana/.config/commander", "/home/ana"), "~/.config/commander");
	assert.equal(tildePath("/home/ana", "/home/ana/"), "~");
	assert.equal(tildePath("/home/anabel/x", "/home/ana"), "/home/anabel/x");
	assert.equal(tildePath("C:/Users/ana/.data/commander", "C:/Users/ana"), "~/.data/commander");
	assert.equal(tildePath("/srv/x", ""), "/srv/x");
});

test("localSession: the page and the daemon both on this machine's loopback", () => {
	for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]", "::1", "LOCALHOST"]) assert.ok(localSession(host, true), host);
	for (const host of ["192.0.2.1", "example.com", "127.0.0.1.example.com", "", "0.0.0.0"]) assert.ok(!localSession(host, true), host);
	assert.ok(!localSession("127.0.0.1", false), "a daemon elsewhere");
});
