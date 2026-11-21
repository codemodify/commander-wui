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

test("contract: every dialog's layout holds its fields and buttons, and only its own", () => {
	const contract = generate();
	const shown = (id: string) => ![...contract.buttons, ...contract.fields].some((one) => one.id === id && one.shows === "alwaysHidden");
	for (const dialog of contract.dialogs) {
		const { layout } = dialog;
		const named: string[] = [];
		const walk = (items: readonly Record<string, unknown>[]) => {
			for (const item of items) {
				for (const key of ["field", "list", "button"]) if (typeof item[key] === "string") named.push(item[key] as string);
				for (const button of (item.buttons as string[] | undefined) ?? []) named.push(button);
				for (const part of (item.row as Record<string, unknown>[] | undefined) ?? []) named.push(...((part.buttons as string[] | undefined) ?? []));
				if (item.items) walk(item.items as Record<string, unknown>[]);
			}
		};
		walk(layout.items as unknown as Record<string, unknown>[]);
		for (const item of layout.footer) {
			if (item.button) named.push(item.button);
			if (item.link) named.push(item.link);
		}
		for (const item of layout.header ?? []) named.push(item.button);
		if (layout.close) named.push(`${dialog.id}.x`);
		const own = [...dialog.fields, ...dialog.buttons].filter(shown);
		assert.deepEqual(own.filter((id) => !named.includes(id)), [], `${dialog.id}: not in its layout`);
		assert.deepEqual(named.filter((id) => !own.includes(id)), [], `${dialog.id}: not its own`);
		assert.ok(layout.title, `${dialog.id}: no title`);
		// the right group follows the left one
		const sides = layout.footer.map((item) => item.side);
		assert.deepEqual(sides, [...sides].sort(), `${dialog.id}: a left button after a right one`);
		assert.ok(layout.footer.filter((item) => item.primary).length <= 1, `${dialog.id}: more than one primary`);
	}
});

test("contract: the button bars are as the page's CSS places them", () => {
	const bar = (id: string) => generate().dialogs.find((dialog) => dialog.id === id)!.layout.footer.map((item) =>
		`${item.side}:${item.button ?? item.text}${item.primary ? "*" : ""}${item.cancel ? "~" : ""}`);
	// .cancel, then .primary, on the right; the others on the left in the markup's order
	assert.deepEqual(bar("drop"), ["left:drop.move", "left:drop.moveQueue", "left:drop.copyQueue", "right:drop.cancel~", "right:drop.copy*"]);
	assert.deepEqual(bar("opConfirm"), ["left:opConfirm.queue", "right:opConfirm.cancel~", "right:opConfirm.ok*"]);
	assert.deepEqual(bar("connectionEditor"), ["right:connectionEditor.cancel~", "right:connectionEditor.save*"]);
	// no .cancel: the primary alone on the right; a dialog's own rule (Run All) too
	assert.deepEqual(bar("settings"), ["left:daemon's config …", "left:daemon's data …", "right:settings.close*"]);
	assert.deepEqual(bar("opsQueue"), ["right:opsQueue.runAll"]);
	assert.deepEqual(bar("syncJobs"), ["right:syncJobs.new*"]);
});

test("contract: a dialog's words the code sets are its prompts' (uitable.ts)", () => {
	const contract = generate();
	const dialog = (id: string) => contract.dialogs.find((one) => one.id === id)!.layout;
	assert.deepEqual(dialog("confirm").prompts?.map((prompt) => prompt.id), ["confirm.trash", "confirm.deleteForGood", "confirm.removeSync", "confirm.removeConnection", "confirm.renameTaken", "confirm.emptyTrash", "confirm.removeTrash"]);
	assert.equal(dialog("opConfirm").prompts?.find((prompt) => prompt.id === "opConfirm.transfer")?.text, "{Verb} {what} to {destination}?");
	assert.deepEqual(dialog("opConfirm").footer.map((item) => item.label), ["{Verb} Q", "Cancel", "{Verb}"]);
	assert.deepEqual(dialog("syncJob").items.map((item) => ("label" in item ? item.label ?? "" : "")), ["Job name", "Source", "Destination", "Interval (min)", ""]);
});

test("contract: a question that loses data defaults to the answer that loses none (R211), the others to the primary", () => {
	const contract = generate();
	const defaults: Record<string, string> = {};
	for (const dialog of contract.dialogs) {
		for (const prompt of dialog.layout?.prompts ?? []) {
			if (!prompt.default) continue;
			defaults[prompt.id] = prompt.default;
			assert.ok(dialog.layout!.footer.some((item) => item.button === prompt.default && !item.primary), `${prompt.id}: ${prompt.default} is not a button of its bar's, or is its primary`);
		}
	}
	assert.deepEqual(defaults, {
		"confirm.trash": "confirm.cancel",
		"confirm.deleteForGood": "confirm.cancel",
		"confirm.removeSync": "confirm.cancel",
		"confirm.removeConnection": "confirm.cancel",
		"confirm.emptyTrash": "confirm.cancel",
		"confirm.removeTrash": "confirm.cancel",
		"opConfirm.trash": "opConfirm.cancel",
		"opConfirm.deleteForGood": "opConfirm.cancel",
		"overwrite.conflict": "overwrite.skip",
		"question.confirmCancelFirst": "question.cancel",
	});
});

test("contract: the file list is the page's: its columns, its rows' icons by kind, names with no mark", () => {
	const { list } = generate();
	assert.deepEqual(list.columns.map((column) => `${column.id}:${column.title}:${column.align}`), ["icon::center", "name:Name:left", "size:Size:right", "mtime:Modified:right"]);
	assert.equal(list.header.case, "upper");
	assert.deepEqual(list.rowIcons.map((one) => `${one.kind}:${one.icon}`), ["folder:icon-folder", "file:icon-file"]);
	assert.equal(list.name.text, "{name}");
	assert.equal(list.link.icon, "icon-target");
});
