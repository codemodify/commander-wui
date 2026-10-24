// places' parent mirrors the daemon's workspace.Parent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parent } from "./places.ts";

test("parent", () => {
	const cases: [string, string | null][] = [
		["/home/ana", "/home"], ["/home", "/"], ["/", null], ["C:/Users", "C:/"], ["C:/", null],
		["//server/share/docs/a", "//server/share/docs"], ["//server/share/docs", "//server/share/"],
		["//server/share/", null], ["//server/share", null],
	];
	for (const [path, want] of cases) assert.equal(parent({ path })?.path ?? null, want, path);
	assert.deepEqual(parent({ path: "", archive: "/tmp/a.zip" }), { connection: undefined, path: "/tmp" });
	assert.deepEqual(parent({ connection: "c", path: "srv" }), { connection: "c", archive: undefined, path: "" });
});
