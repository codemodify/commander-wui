// places' parent mirrors the daemon's workspace.Parent (its TestParent),
// archiveFile and archiveRoot commanderapi's Place.ArchiveFile and ArchiveRoot.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Place } from "./commanderapi.ts";
import { archiveFile, archivePath, archiveRoot, base, child, key, parent, same } from "./places.ts";

/** plain is a place as JSON carries it: no undefined fields. */
const plain = (place: Place | null): Place | null => (place ? JSON.parse(JSON.stringify(place)) : null);

test("parent", () => {
	const cases: [string, string | null][] = [
		["/home/ana", "/home"], ["/home", "/"], ["/", null], ["C:/Users", "C:/"], ["C:/", null],
		["//server/share/docs/a", "//server/share/docs"], ["//server/share/docs", "//server/share/"],
		["//server/share/", null], ["//server/share", null],
	];
	for (const [path, want] of cases) assert.equal(parent({ path })?.path ?? null, want, path);
	const places: [Place, Place | null][] = [
		[{ connection: "c", path: "srv/www" }, { connection: "c", path: "srv" }],
		[{ connection: "c", path: "srv" }, { connection: "c", path: "" }],
		[{ connection: "c", path: "" }, null],
		[{ path: "docs", archive: "/tmp/a.zip" }, { path: "", archive: "/tmp/a.zip" }],
		[{ path: "", archive: "/tmp/a.zip" }, { path: "/tmp" }],
		[{ connection: "c", path: "", archive: "a.zip" }, { connection: "c", path: "" }],
		// an archive inside an archive: up its folders, then out to the outer one
		[{ path: "x", archive: "in/b.zip", outer: ["/tmp/a.zip"] }, { path: "", archive: "in/b.zip", outer: ["/tmp/a.zip"] }],
		[{ path: "", archive: "in/b.zip", outer: ["/tmp/a.zip"] }, { path: "in", archive: "/tmp/a.zip" }],
		[{ path: "", archive: "b.zip", outer: ["/tmp/a.zip"] }, { path: "", archive: "/tmp/a.zip" }],
		[{ path: "", archive: "c.zip", outer: ["/tmp/a.zip", "b.zip"] }, { path: "", archive: "b.zip", outer: ["/tmp/a.zip"] }],
		[{ connection: "c", path: "", archive: "in/b.zip", outer: ["a.zip"] }, { connection: "c", path: "in", archive: "a.zip" }],
	];
	for (const [place, want] of places) assert.deepEqual(plain(parent(place)), want, JSON.stringify(place));
});

test("key and same carry the outer archives", () => {
	const inner: Place = { path: "x", archive: "b.zip", outer: ["/tmp/a.zip"] };
	const others: Place[] = [
		{ path: "x", archive: "b.zip" },
		{ path: "x", archive: "b.zip", outer: ["/tmp/z.zip"] },
		{ path: "x", archive: "b.zip", outer: ["/tmp/a.zip", "b.zip"] },
		{ path: "x", archive: "/tmp/a.zip", outer: ["b.zip"] },
	];
	assert.ok(same(inner, { path: "x", archive: "b.zip", outer: ["/tmp/a.zip"] }));
	assert.equal(key(inner), key({ path: "x", archive: "b.zip", outer: ["/tmp/a.zip"] }));
	for (const other of others) {
		assert.ok(!same(inner, other), JSON.stringify(other));
		assert.notEqual(key(inner), key(other), JSON.stringify(other));
	}
	assert.ok(same({ path: "/a" }, { path: "/a", outer: [] }));
	assert.ok(same({ path: "/a" }, { path: "/a", outer: null }));
	assert.equal(key({ path: "/a" }), key({ path: "/a", outer: [] }));
});

test("archiveRoot and archiveFile", () => {
	const cases: [Place, Place][] = [
		[{ path: "/tmp/a.zip" }, { path: "", archive: "/tmp/a.zip" }],
		[{ connection: "c", path: "srv/a.zip" }, { connection: "c", path: "", archive: "srv/a.zip" }],
		[{ path: "in/b.zip", archive: "/tmp/a.zip" }, { path: "", archive: "in/b.zip", outer: ["/tmp/a.zip"] }],
		[{ path: "c.zip", archive: "b.zip", outer: ["/tmp/a.zip"] }, { path: "", archive: "c.zip", outer: ["/tmp/a.zip", "b.zip"] }],
	];
	for (const [file, root] of cases) {
		assert.deepEqual(plain(archiveRoot(file)), root, JSON.stringify(file));
		assert.deepEqual(plain(archiveFile(root)), file, JSON.stringify(root));
	}
	const outside: Place = { path: "/tmp" };
	assert.equal(archiveFile(outside), outside);
	// no aliasing: the root's outer archives are its own
	const file: Place = { path: "c.zip", archive: "b.zip", outer: ["/tmp/a.zip"] };
	archiveRoot(file).outer!.push("x");
	assert.deepEqual(file.outer, ["/tmp/a.zip"]);
	const folder: Place = { path: "", archive: "b.zip", outer: ["/tmp/a.zip"] };
	child(folder, "d").outer!.push("x");
	parent(child(folder, "d"))!.outer!.push("x");
	assert.deepEqual(folder.outer, ["/tmp/a.zip"]);
});

test("archivePath and base name a nested place", () => {
	assert.equal(archivePath({ path: "/tmp" }), "/tmp");
	assert.equal(archivePath({ path: "", archive: "/tmp/a.zip" }), "/tmp/a.zip!/");
	assert.equal(archivePath({ path: "docs/x", archive: "/tmp/a.zip" }), "/tmp/a.zip!/docs/x");
	assert.equal(archivePath({ path: "x", archive: "in/inner.zip", outer: ["/tmp/outer.zip"] }), "/tmp/outer.zip!/in/inner.zip!/x");
	assert.equal(archivePath({ path: "", archive: "c.zip", outer: ["/tmp/a.zip", "b.zip"] }), "/tmp/a.zip!/b.zip!/c.zip!/");
	assert.equal(base({ path: "", archive: "in/inner.zip", outer: ["/tmp/outer.zip"] }), "inner.zip");
	assert.equal(base({ path: "in/x", archive: "in/inner.zip", outer: ["/tmp/outer.zip"] }), "x");
});
