// Small rules the panes follow: the file-type groups a copy can exclude,
// which names are archives, a tab's history, where a dragged tab lands.
// No DOM.

import type { ArchiveFormat, Place, SourceDescription, Tab } from "../commanderapi.ts";

/** The settings the panes read; the settings dialog writes them. */
export const Settings = {
	/** doubleClickOpens: "true" opens a file with the system's program on Enter or double-click; else the viewer. */
	doubleClickOpens: "settings/double_click_opens_file",
	/** fileTypes + group: a built-in group's extensions (or names, for coding_folders), comma-separated. */
	fileTypes: "settings/file_types_",
	/** customFileTypes + name: a custom group's. */
	customFileTypes: "settings/file_types_custom_",
	/** customGroups: the names of the groups a person added, comma-separated. */
	customGroups: "settings/file_types_custom_groups",
} as const;

/** The file-type groups every exclude filter offers, with their labels. */
export const StandardGroups: readonly [string, string][] = [
	["video", "Video"],
	["audio", "Audio"],
	["pictures", "Pictures"],
	["documents", "Documents"],
	["disk_images", "Disk images"],
	["archives", "Archives"],
	["coding", "Coding"],
	["coding_folders", "Coding folders"],
];

/** DefaultFileTypes are the groups' extensions when the settings name none. */
export const DefaultFileTypes: Readonly<Record<string, string>> = {
	video: "mp4,mkv,avi,mov,webm,m4v,mpg,mpeg,wmv,flv,3gp",
	audio: "mp3,flac,wav,aac,ogg,m4a,wma,opus,ape",
	pictures: "jpg,jpeg,png,gif,bmp,webp,svg,tiff,tif,heic,raw,ico",
	documents: "pdf,doc,docx,xls,xlsx,ppt,pptx,odt,ods,odp,txt,rtf,md,epub,mobi",
	disk_images: "iso,img,vhd,vhdx,vmdk,qcow2,qcow,vdi,dmg,bin,cue,nrg,toast,wim,udf",
	archives: "zip,7z,rar,tar,gz,bz2,xz,tgz,tbz2,txz,lz,lzma,zst,cab,arj,ace,lzh,z,sit",
	coding: "js,mjs,cjs,ts,jsx,tsx,py,pyi,go,rs,c,h,cpp,cc,cxx,hpp,hh,java,kt,kts,swift,rb,php,cs,m,mm,sh,bash,zsh,fish,sql,html,htm,css,scss,sass,less,json,jsonc,yaml,yml,xml,toml,ini,lua,pl,r,scala,clj,cljs,ex,exs,elm,dart,vue,svelte,asm,s,ipynb,proto",
	coding_folders: "node_modules,target,dist,build,out,bin,obj,.venv,venv,env,__pycache__,.pytest_cache,.mypy_cache,.tox,.cache,.gradle,.idea,.vscode,Pods,DerivedData,bower_components,.next,.nuxt,.parcel-cache,.turbo,vendor,deps,_build,coverage,.nyc_output,.terraform,cmake-build-debug,cmake-build-release",
};

/** fileTypeGlobs is a group's patterns: "*.<ext>" for each extension, coding_folders' names as they are. */
export function fileTypeGlobs(settings: Readonly<Record<string, string>>, group: string): string[] {
	const key = (group in DefaultFileTypes ? Settings.fileTypes : Settings.customFileTypes) + group;
	const raw = (settings[key] || DefaultFileTypes[group] || "").trim();
	const items = raw.split(",").map((item) => item.trim().replace(/^\./, "")).filter(Boolean);
	if (group === "coding_folders") return items;
	return items.map((ext) => "*." + ext.toLowerCase());
}

/** customGroups are the groups a person added in the settings. */
export function customGroups(settings: Readonly<Record<string, string>>): string[] {
	return (settings[Settings.customGroups] || "").split(",").map((name) => name.trim()).filter(Boolean);
}

/** groupLabel is a custom group's name as a label. */
export function groupLabel(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1);
}

/** splitPatterns reads the patterns typed in a filter's Custom field. */
export function splitPatterns(text: string): string[] {
	return text.split(",").map((pattern) => pattern.trim()).filter(Boolean);
}

/** archiveExtensions are the extensions the archive sources open, lower case, longest first. */
export function archiveExtensions(sources: readonly SourceDescription[]): string[] {
	const found = new Set<string>();
	for (const source of sources) {
		if (source.kind !== "archive") continue;
		for (const ext of source.extensions ?? []) if (ext) found.add(ext.toLowerCase());
	}
	return [...found].sort((a, b) => b.length - a.length);
}

/** packFormats are the kinds of archive the archive sources write, in the sources' order, a kind (its extension,
 * whatever its case) once: what the pack menu offers. */
export function packFormats(sources: readonly SourceDescription[]): ArchiveFormat[] {
	const seen = new Set<string>();
	const found: ArchiveFormat[] = [];
	for (const source of sources) {
		if (source.kind !== "archive") continue;
		for (const format of source.writes ?? []) {
			const key = format.extension.toLowerCase();
			if (!format.extension || seen.has(key)) continue;
			seen.add(key);
			found.push({ extension: format.extension, label: format.label || format.extension });
		}
	}
	return found;
}

/** PluginGroup is a heading of the settings' plugins and its sources. */
export interface PluginGroup {
	kind: string;
	title: string;
	sources: SourceDescription[];
}

/** pluginGroups groups the sources by the kind each declares (lists["settings.plugins"].groups' headings first, in order, then any other
 * kind under its own, capitalised, by kind), each sorted by title without case, then by name; an empty heading is left out. */
export function pluginGroups(sources: readonly SourceDescription[], known: readonly { kind: string; title: string }[]): PluginGroup[] {
	const groups: PluginGroup[] = known.map((group) => ({ kind: group.kind, title: group.title, sources: [] }));
	const others = new Map<string, PluginGroup>();
	for (const source of sources) {
		const kind = source.kind || "other";
		let group = groups.find((one) => one.kind === kind) ?? others.get(kind);
		if (!group) {
			group = { kind, title: kind.charAt(0).toUpperCase() + kind.slice(1), sources: [] };
			others.set(kind, group);
		}
		group.sources.push(source);
	}
	const all = [...groups, ...[...others.values()].sort((a, b) => a.kind.localeCompare(b.kind))];
	for (const group of all) {
		group.sources.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || a.name.localeCompare(b.name));
	}
	return all.filter((group) => group.sources.length > 0);
}

/** localSession tells whether the page is a local session: its address (location.hostname) and the daemon's (GET
 * /daemon.json's local) both this machine's loopback, so the daemon's desktop is the person's. */
export function localSession(pageHost: string, daemonLocal: boolean): boolean {
	const host = pageHost.replace(/^\[|\]$/g, "").toLowerCase();
	return daemonLocal && (host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host));
}

/** tildePath is a path in home written from "~" ("~/.config/commander"); one outside home as it is. */
export function tildePath(path: string, home: string): string {
	const root = home.replace(/\/+$/, "");
	if (!root) return path;
	if (path === root) return "~";
	return path.startsWith(root + "/") ? "~" + path.slice(root.length) : path;
}

/** isArchive tells whether a name ends with one of the extensions (".tar.gz" before ".gz"). */
export function isArchive(name: string, extensions: readonly string[]): boolean {
	const lower = name.toLowerCase();
	return extensions.some((ext) => lower.endsWith(ext) && lower.length > ext.length);
}

/** HistoryStep is a place in a tab's history and where it is in it. */
export interface HistoryStep {
	index: number;
	place: Place;
}

/** history is where Back (the most recent first) or Forward (the nearest first) can go. */
export function history(tab: Tab, direction: "back" | "forward"): HistoryStep[] {
	const steps: HistoryStep[] = [];
	const all = tab.history ?? [];
	const at = tab.historyIndex ?? 0;
	if (direction === "back") for (let i = at - 1; i >= 0; i--) steps.push({ index: i, place: all[i] });
	else for (let i = at + 1; i < all.length; i++) steps.push({ index: i, place: all[i] });
	return steps;
}

/**
 * moveIndex is MoveTab's index for a tab dropped before the tab at drop
 * (drop = the count: at the end): within its own pane the tab leaves its
 * place first, so a drop to its right lands one lower.
 */
export function moveIndex(samePane: boolean, from: number, drop: number): number {
	if (samePane && from >= 0 && from < drop) return drop - 1;
	return drop;
}

/** expandHome puts the home folder for a leading "~" in a typed path. */
export function expandHome(typed: string, home: string): string {
	if (typed === "~") return home;
	if (typed.startsWith("~/")) return home.replace(/\/+$/, "") + typed.slice(1);
	return typed;
}
