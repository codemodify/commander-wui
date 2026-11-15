// The web renderer's themes: index.html's palettes (body[data-theme=…]),
// kept in the workspace as the web's entry of Snapshot.Themes, which every
// web page shares; the desktop's and the terminal's entries are their own
// toolkits' names and are never read or set here.

import type { Command, Theme } from "../commanderapi.ts";

/** webRenderer is the web's kind of renderer (commanderapi.WebRenderer), its key in Snapshot.Themes. */
export const webRenderer = "web";

/** defaultTheme is what a workspace with no web entry, or one this page does not know, shows. */
export const defaultTheme = "light";

/** themes are the web's themes, in the order Settings lists them, with their labels. */
export const themes: readonly { readonly name: string; readonly label: string }[] = [
	{ name: "light", label: "Light" },
	{ name: "dark", label: "Dark" },
	{ name: "high-contrast-dark", label: "High Contrast · Dark" },
	{ name: "high-contrast-light", label: "High Contrast · Light" },
];

/** label is a theme's label in Settings, the default marked. */
export function label(theme: { name: string; label: string }): string {
	return theme.name === defaultTheme ? `${theme.label} (default)` : theme.label;
}

/** webTheme is the theme the web shows for the workspace's themes: its entry when known, the default otherwise. */
export function webTheme(byRenderer: Record<string, string> | null | undefined): string {
	const name = byRenderer?.[webRenderer] ?? "";
	return themes.some((theme) => theme.name === name) ? name : defaultTheme;
}

/** setTheme is the command choosing name as the web's theme. */
export function setTheme(name: string): Command {
	return { setTheme: { renderer: webRenderer, theme: name } };
}

/** applyTheme puts a Change.Theme in a renderer's themes: an empty theme removes its entry (the default). */
export function applyTheme(byRenderer: Record<string, string>, change: Theme): void {
	if (change.theme === "") delete byRenderer[change.renderer];
	else byRenderer[change.renderer] = change.theme;
}
