// The contract (contract/contract.json) is the web's code as it is now: it
// is generated from it (contract/generate.ts: keytable.ts, uitable.ts,
// index.html's data-ui attributes, the settings), and generating finds no
// button, link or field without an ID and no condition nobody defined.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contractFile, generate, parseHtml, render } from "../../contract/generate.ts";

test("contract.json is fresh (node contract/generate.ts writes it)", () => {
	assert.equal(readFileSync(contractFile, "utf8"), render(generate()));
});

test("contract: IDs are unique, and every dialog's buttons are buttons", () => {
	const contract = generate();
	const ids = [...contract.buttons.map((button) => button.id), ...contract.fields.map((field) => field.id)];
	assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
	for (const dialog of contract.dialogs) for (const id of dialog.buttons) assert.ok(contract.buttons.some((button) => button.id === id), id);
	assert.ok(contract.menus.every((menu) => menu.items.length > 0 || menu.entries), "a menu with neither items nor entries");
});

test("contract: a button index.html holds without a data-ui is found", () => {
	const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
	assert.ok(parseHtml(html).children.length > 0);
	assert.ok(!/<button(?![^>]*data-ui=)[^>]*>/.test(html.replace(/<!--[\s\S]*?-->/g, "")), "a <button> without data-ui");
});

test("scenarios: every step is one of the vocabulary's, every ID one the contract has", async () => {
	const { check, idsOf, verbs } = await import("../../contract/scenario.ts");
	const { readdirSync } = await import("node:fs");
	const folder = new URL("../../contract/scenarios/", import.meta.url);
	const ids = idsOf(generate());
	const files = readdirSync(folder).filter((name) => name.endsWith(".json"));
	assert.ok(files.length >= 15, `${files.length} scenarios`);
	for (const file of files) assert.deepEqual(check(JSON.parse(readFileSync(new URL(file, folder), "utf8")), ids), [], file);
	// the schema the Go drivers read names the same steps
	const schema = JSON.parse(readFileSync(new URL("../../contract/scenario.schema.json", import.meta.url), "utf8")) as { $defs: { step: { oneOf: { required: string[] }[] } } };
	assert.deepEqual(schema.$defs.step.oneOf.map((step) => step.required[0]), [...verbs]);
});
