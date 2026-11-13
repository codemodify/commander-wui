// What the panes' parts share: the App, the column model, which pane is
// active, the other pane, the archives' extensions.

import type { App, PaneID } from "../app.ts";
import type { ArchiveFormat, Command } from "../commanderapi.ts";
import { failed } from "../dialogs.ts";
import type { PaneView } from "./pane.ts";

/** Column is a column of /columns.json (commanderd's pkg/columns). */
export interface Column {
	id: string;
	title: string;
	minWidth: number;
	weight: number;
	align: string;
	sortable: boolean;
	/** fixed pins the column to N characters ("9ch"). */
	fixed?: string;
}

/** DefaultColumns stand in until /columns.json is read, and when it cannot be. */
export const DefaultColumns: Column[] = [
	{ id: "icon", title: "", minWidth: 18, weight: 0, align: "center", sortable: false },
	{ id: "name", title: "Name", minWidth: 180, weight: 3, align: "left", sortable: true },
	{ id: "size", title: "Size", minWidth: 70, weight: 0, align: "right", sortable: true, fixed: "9ch" },
	{ id: "mtime", title: "Modified", minWidth: 130, weight: 0, align: "right", sortable: true, fixed: "16ch" },
];

export interface Shared {
	app: App;
	columns: Column[];
	/** activePane is the pane the keys go to: the workspace's, or the one just asked for. */
	activePane(): PaneID;
	/** activate makes a pane the active one. */
	activate(pane: PaneID): void;
	pane(id: PaneID): PaneView;
	/** archives are the extensions the archive sources open. */
	archives(): Promise<string[]>;
	/** packFormats are the kinds of archive the archive sources write, a kind once, in the sources' order. */
	packFormats(): Promise<ArchiveFormat[]>;
	/** os is the daemon's machine's ("linux", "windows", …), "" until known. */
	os(): string;
}

/** apply sends commands to the daemon, telling the person when they fail. */
export async function apply(app: App, what: string, ...commands: Command[]): Promise<boolean> {
	try {
		await app.workspace.apply(...commands);
		return true;
	} catch (error) {
		await failed(what, error);
		return false;
	}
}

/** charWidth is the pixel width of a character of the list's font, measured once (again after forgetCharWidth). */
let measured = 0;

/** forgetCharWidth has charWidth measure again: the interface's text size changed. */
export function forgetCharWidth(): void {
	measured = 0;
}
export function charWidth(): number {
	if (measured > 0) return measured;
	const probe = document.createElement("span");
	probe.style.cssText = "position:absolute;visibility:hidden;font-family:'GoFramework Code',ui-monospace,'SF Mono',Menlo,monospace;font-size:calc(13px * var(--text-scale, 1));white-space:pre";
	probe.textContent = "0".repeat(20);
	document.body.appendChild(probe);
	const width = probe.getBoundingClientRect().width / 20;
	probe.remove();
	measured = width > 0 ? width : 7.5;
	return measured;
}

/** gridTemplate is the rows' and the header's grid columns: fixed columns by characters, the flexing one taking the rest. */
export function gridTemplate(columns: Column[]): string {
	return columns
		.map((column) => {
			if (column.fixed) {
				const chars = /^(\d+(?:\.\d+)?)ch$/.exec(column.fixed);
				return chars ? Math.ceil(parseFloat(chars[1]) * charWidth()) + "px" : column.fixed;
			}
			if (column.weight > 0) return "minmax(0, 1fr)";
			return (column.minWidth || 24) + "px";
		})
		.join(" ");
}
