// Tests of the workspace mirror: node --test web/src/workspace.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Snapshot, Update, Workspace as WorkspaceAPI } from "./commanderapi.ts";
import { Workspace, type Changed } from "./workspace.ts";
import { webRenderer, webTheme } from "./features/themes.ts";

/** follow attaches a mirror to these updates and returns what each told its listener. */
async function follow(updates: Update[]): Promise<{ workspace: Workspace; seen: Changed[] }> {
	let done!: () => void;
	const finished = new Promise<void>((resolve) => (done = resolve));
	const api = {
		Attach: async () => (async function* () {
			yield* updates;
			done();
		})(),
	} as unknown as WorkspaceAPI;
	const workspace = new Workspace(api);
	const seen: Changed[] = [];
	workspace.listen((changed) => seen.push(changed));
	workspace.attach();
	await finished;
	return { workspace, seen };
}

test("themes: the snapshot's, then each kind's change", async () => {
	const snapshot = { version: 1, themes: { web: "light", terminal: "mono" } } as unknown as Snapshot;
	const { workspace, seen } = await follow([
		{ version: 1, snapshot },
		{ version: 2, changes: [{ theme: { renderer: "terminal", theme: "amber" } }] },
		{ version: 3, changes: [{ theme: { renderer: "web", theme: "high-contrast-dark" } }] },
		{ version: 4, changes: [{ theme: { renderer: "web", theme: "" } }] },
	]);
	assert.equal(seen.length, 4);
	assert.equal(seen[0].whole, true);
	assert.deepEqual([...seen[1].themes], ["terminal"]);
	assert.equal(seen[1].themes.has(webRenderer), false);
	assert.deepEqual([...seen[2].themes], ["web"]);
	assert.deepEqual([...seen[3].themes], ["web"]);
	assert.deepEqual(workspace.state?.themes, { terminal: "amber" });
	assert.equal(webTheme(workspace.state?.themes), "light");
	assert.equal(workspace.state?.version, 4);
});

test("themes: a snapshot with none is an empty map", async () => {
	const { workspace } = await follow([{ version: 1, snapshot: { version: 1, themes: null } as unknown as Snapshot }]);
	assert.deepEqual(workspace.state?.themes, {});
});
