// Tests of the text sizes: node --test web/src/features/textsize.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultTextSize, stepTextSize, terminalTextSizeKey, textSizeKey, textSizeLabel, textSizeOf, textSizes, textSizeSetting } from "./textsize.ts";
import { fieldSettings } from "../uitable.ts";

test("the sizes: 70% to 200% by 10, 100% the default", () => {
	assert.equal(textSizes[0], 70);
	assert.equal(textSizes[textSizes.length - 1], 200);
	for (let i = 1; i < textSizes.length; i++) assert.equal(textSizes[i]! - textSizes[i - 1]!, 10);
	assert.ok(textSizes.includes(defaultTextSize));
	assert.equal(textSizeLabel(100), "100% (default)");
	assert.equal(textSizeLabel(120), "120%");
});

test("a setting reads as one of the sizes, else the default", () => {
	assert.equal(textSizeOf(undefined), 100);
	assert.equal(textSizeOf(""), 100);
	assert.equal(textSizeOf("130"), 130);
	assert.equal(textSizeOf("135"), 100);
	assert.equal(textSizeOf("900"), 100);
	assert.equal(textSizeOf("big"), 100);
});

test("a step goes to the next size, stops at the ends; 0 is the default", () => {
	assert.equal(stepTextSize(100, 1), 110);
	assert.equal(stepTextSize(100, -1), 90);
	assert.equal(stepTextSize(200, 1), 200);
	assert.equal(stepTextSize(70, -1), 70);
	assert.equal(stepTextSize(150, 0), 100);
	assert.equal(stepTextSize(135, 1), 110, "a size not offered steps from the default");
	assert.equal(textSizeSetting(100), "", "the default removes the setting");
	assert.equal(textSizeSetting(120), "120");
});

test("the keys are per kind of renderer, and the contract's", () => {
	assert.equal(textSizeKey("web"), "web.textSize");
	assert.equal(terminalTextSizeKey("desktop"), "desktop.terminalTextSize");
	assert.equal(fieldSettings["settings.textSize"]!.key, "{renderer}.textSize");
	assert.equal(fieldSettings["settings.terminalTextSize"]!.key, "{renderer}.terminalTextSize");
	assert.deepEqual(fieldSettings["settings.textSize"]!.values, textSizes.map(String));
	assert.equal(fieldSettings["settings.textSize"]!.default, "100");
});

test("the page's text sizes follow --text-scale: every font size in index.html but the quick viewer's lines", () => {
	const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
	const fixed = page.split("\n").filter((line) => /font-size:\s*\d+(\.\d+)?px/.test(line) && !/\.qv-lines/.test(line));
	assert.deepEqual(fixed, []);
	assert.match(page, /:root \{ --text-scale: 1; \}/);
	for (const id of ["settings-text-size", "settings-terminal-text-size", "settings-text-size-reset", "settings-terminal-text-size-reset"]) assert.match(page, new RegExp(`id="${id}"`));
});
