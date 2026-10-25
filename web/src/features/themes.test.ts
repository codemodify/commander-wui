// Tests of the web's themes: node --test web/src/features/themes.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyTheme, defaultTheme, label, setTheme, themes, webRenderer, webTheme } from "./themes.ts";

test("the list is index.html's palettes, the default first and marked", () => {
	assert.deepEqual(themes.map((theme) => theme.name), ["dark", "light", "high-contrast-dark", "high-contrast-light"]);
	assert.equal(defaultTheme, "dark");
	assert.deepEqual(themes.map(label), ["Dark (default)", "Light", "High Contrast · Dark", "High Contrast · Light"]);
	const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
	assert.match(page, /:root \{ \/\* dark \(default\) \*\//);
	for (const theme of themes) {
		if (theme.name !== defaultTheme) assert.ok(page.includes(`body[data-theme="${theme.name}"]`), theme.name);
	}
});

test("webTheme reads only the web's entry; none or an unknown name is the default", () => {
	assert.equal(webTheme(null), "dark");
	assert.equal(webTheme({}), "dark");
	assert.equal(webTheme({ web: "light" }), "light");
	assert.equal(webTheme({ web: "high-contrast-light", desktop: "Dark", terminal: "mono" }), "high-contrast-light");
	assert.equal(webTheme({ desktop: "light", terminal: "light" }), "dark");
	assert.equal(webTheme({ web: "Solarized" }), "dark");
	assert.equal(webTheme({ web: "" }), "dark");
});

test("setTheme sets the web's theme", () => {
	assert.equal(webRenderer, "web");
	assert.deepEqual(setTheme("light"), { setTheme: { renderer: "web", theme: "light" } });
});

test("applyTheme sets one kind's entry; an empty theme removes it", () => {
	const byRenderer: Record<string, string> = { web: "light", terminal: "mono" };
	applyTheme(byRenderer, { renderer: "desktop", theme: "Dark" });
	assert.deepEqual(byRenderer, { web: "light", terminal: "mono", desktop: "Dark" });
	applyTheme(byRenderer, { renderer: "web", theme: "high-contrast-dark" });
	assert.equal(webTheme(byRenderer), "high-contrast-dark");
	applyTheme(byRenderer, { renderer: "web", theme: "" });
	assert.deepEqual(byRenderer, { terminal: "mono", desktop: "Dark" });
	assert.equal(webTheme(byRenderer), "dark");
});
