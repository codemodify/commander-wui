// The settings dialog (the gear): the web's theme (SetTheme for the web
// renderer, themes.ts); the programs the
// daemon launches, kept as its settings "launch.editor", "launch.terminal",
// "launch.compare" (and "launch.viewer"), each a JSON array, the program
// and its arguments, picked from lists of command lines kept beside them
// ("launch.editor.list"); what a double-click does and the file-type groups
// of the Exclude filters, under the old UI's keys; and the sources the
// plugins bring.

import type { App } from "../app.ts";
import { DeleteForGood, DeleteModeKey, DeleteToTrash, type DaemonInfo } from "../commanderapi.ts";
import { pluginGroups, tildePath } from "../panes/rules.ts";
import { failed, inputFor, tell } from "../dialogs.ts";
import { argvSetting, formatCommandLine, parseArgvSetting, parseChoices, parseCommandLine } from "./argv.ts";
import { byId, glyph, iconButton, make, svgIcon } from "./dom.ts";
import { customGroups, customGroupsKey, defaults, doubleClickKey, groupLabel, groups, key as typeKey, validGroupName } from "./filetypes.ts";
import { label as themeLabel, setTheme, themes, webRenderer, webTheme } from "./themes.ts";
import { buttons, lists } from "../uitable.ts";
import { defaultTextSize, terminalTextSizeKey, textSizeKey, textSizeLabel, textSizeOf, textSizes, textSizeSetting } from "./textsize.ts";

/** A program the daemon launches: its setting, its list, its select in the dialog, its defaults. */
export interface Program {
	kind: string;
	setting: string;
	select: string;
	defaults: string[];
	hint: string;
}

export const programs: Program[] = [
	{ kind: "viewer", setting: "launch.viewer", select: "settings-viewer", defaults: [], hint: "{path}" },
	{ kind: "editor", setting: "launch.editor", select: "settings-editor", defaults: ["code --goto {path}", "gvim {path}"], hint: "{path}" },
	{
		kind: "terminal", setting: "launch.terminal", select: "settings-terminal",
		defaults: ["alacritty --working-directory {folder}", "kitty --directory {folder}", "konsole --workdir {folder}", "gnome-terminal --working-directory={folder}"],
		hint: "{folder}",
	},
	{ kind: "compare", setting: "launch.compare", select: "settings-compare", defaults: ["meld {path} {path2}", "kdiff3 {path} {path2}", "diffuse {path} {path2}"], hint: "{path} {path2}" },
];

/** initSettings sets showSettings. */
export function initSettings(app: App): void {
	const dialog = byId<HTMLDialogElement>("settings-dialog");
	const settings = () => app.workspace.state?.settings ?? {};
	const set = (key: string, value: string) =>
		app.workspace.apply({ setSetting: { key, value } }).catch((error) => failed(`save ${key}`, error));

	// the web's theme: index.html's palettes
	const theme = byId<HTMLSelectElement>("theme-select");
	theme.replaceChildren(...themes.map((found) => new Option(themeLabel(found), found.name)));
	theme.addEventListener("change", () => {
		app.workspace.apply(setTheme(theme.value)).catch((error) => failed("set the theme", error));
	});

	// the text sizes, the web's own (web.textSize, web.terminalTextSize): applied
	// as picked (main.ts, terminals.ts), every page showing the workspace too
	const sizes = [
		{ select: byId<HTMLSelectElement>("settings-text-size"), reset: byId<HTMLButtonElement>("settings-text-size-reset"), key: textSizeKey(webRenderer) },
		{ select: byId<HTMLSelectElement>("settings-terminal-text-size"), reset: byId<HTMLButtonElement>("settings-terminal-text-size-reset"), key: terminalTextSizeKey(webRenderer) },
	];
	for (const { select, reset, key } of sizes) {
		select.replaceChildren(...textSizes.map((size) => new Option(textSizeLabel(size), String(size))));
		select.addEventListener("change", () => set(key, textSizeSetting(textSizeOf(select.value))));
		reset.addEventListener("click", () => {
			select.value = String(defaultTextSize);
			set(key, "");
		});
	}

	// the programs
	const listKey = (program: Program) => `${program.setting}.list`;
	const choices = (program: Program) => parseChoices(settings()[listKey(program)], program.defaults);
	const current = (program: Program) => {
		const argv = parseArgvSetting(settings()[program.setting]);
		return argv ? formatCommandLine(argv) : "";
	};
	const fillProgram = (program: Program) => {
		const select = byId<HTMLSelectElement>(program.select);
		const lines = choices(program);
		const now = current(program);
		if (now && !lines.includes(now)) lines.push(now);
		const auto = program.kind === "viewer" ? "(the quick viewer)" : "(auto: what the system has)";
		select.replaceChildren(
			Object.assign(make("option", { text: auto }), { value: "" }),
			...lines.map((line) => Object.assign(make("option", { text: line }), { value: line })),
		);
		select.value = now;
		select.title = `a command line; ${program.hint} stand for the file${program.kind === "compare" ? "s" : program.kind === "terminal" ? "'s folder" : ""}`;
	};
	for (const program of programs) {
		const select = byId<HTMLSelectElement>(program.select);
		select.addEventListener("change", () => void set(program.setting, select.value ? argvSetting(select.value) : ""));
		byId(`${program.select}-add`).onclick = async () => {
			const line = await inputFor("input.addProgram", {
				kind: program.kind, hint: program.hint, stands: program.hint.includes(" ") ? "stand" : "stands",
				what: program.kind === "compare" ? "the two places" : program.kind === "terminal" ? "the folder" : "the file",
				example: program.defaults[0] ?? "less {path}",
			});
			if (!line) return;
			let argv: string[];
			try {
				argv = parseCommandLine(line);
			} catch (error) {
				await failed("the command line", error);
				return;
			}
			if (argv.length === 0) return;
			const formatted = formatCommandLine(argv);
			const lines = choices(program);
			if (!lines.includes(formatted)) lines.push(formatted);
			await app.workspace.apply(
				{ setSetting: { key: listKey(program), value: JSON.stringify(lines) } },
				{ setSetting: { key: program.setting, value: JSON.stringify(argv) } },
			).catch((error) => failed("save the program", error));
		};
		byId(`${program.select}-del`).onclick = async () => {
			const line = select.value;
			if (!line) return;
			const lines = choices(program).filter((found) => found !== line);
			await app.workspace.apply(
				{ setSetting: { key: listKey(program), value: JSON.stringify(lines) } },
				...(current(program) === line ? [{ setSetting: { key: program.setting, value: "" } }] : []),
			).catch((error) => failed("remove the program", error));
		};
	}
	// the SSH client was the old daemon's: the new one opens SSH terminals itself
	const ssh = byId("settings-ssh-client");
	document.querySelector<HTMLElement>('label[for="settings-ssh-client"]')?.setAttribute("hidden", "");
	ssh.parentElement?.setAttribute("hidden", "");
	ssh.parentElement!.style.display = "none";

	// what a delete does on the daemon's disk (the owner, 2026-11-21)
	const deleteMode = byId<HTMLSelectElement>("settings-delete-mode");
	deleteMode.addEventListener("change", () => void set(DeleteModeKey, deleteMode.value));

	// double-click
	const doubleClick = byId<HTMLInputElement>("settings-dblclick-open");
	doubleClick.addEventListener("change", () => void set(doubleClickKey, doubleClick.checked ? "true" : "false"));

	// the file-type groups
	for (const [group] of groups) {
		const field = byId<HTMLInputElement>(`settings-ft-${group}`);
		field.addEventListener("change", () => void set(typeKey(group), field.value.trim()));
		byId(`settings-ft-${group}-reset`).onclick = () => {
			field.value = defaults[group] ?? "";
			void set(typeKey(group), "");
		};
	}
	const customRows = byId("settings-ft-custom-rows");
	const paintCustom = () => {
		const rows: HTMLElement[] = [];
		for (const name of customGroups(settings())) {
			const field = make("input", {
				style: "width:100%;box-sizing:border-box;background:var(--input-bg);color:var(--fg);border:1px solid var(--border-subtle);border-radius:3px;padding:4px 6px;font:inherit;font-size:calc(12px * var(--text-scale));outline:none",
			});
			field.type = "text";
			field.id = `settings-ft-custom-${name}`;
			field.value = settings()[typeKey(name)] ?? "";
			field.placeholder = "ext1,ext2,…";
			field.addEventListener("change", () => void set(typeKey(name), field.value.trim()));
			const title = make("label", { text: groupLabel(name), style: "color:var(--fg-dim)" });
			title.htmlFor = field.id;
			const remove = iconButton(buttons["settings.removeGroup"].icon, buttons["settings.removeGroup"].title.replace("{group}", groupLabel(name)), () => {
				const rest = customGroups(settings()).filter((found) => found !== name);
				app.workspace.apply({ setSetting: { key: customGroupsKey, value: rest.join(",") } }, { setSetting: { key: typeKey(name), value: "" } })
					.catch((error) => failed("remove the group", error));
			});
			remove.dataset.ui = "settings.removeGroup";
			rows.push(title, field, remove);
		}
		customRows.replaceChildren(...rows);
	};
	byId("settings-ft-add").onclick = async () => {
		const raw = await inputFor("input.addGroup");
		if (!raw) return;
		const name = raw.trim().toLowerCase();
		if (!validGroupName(name)) {
			await tell("info.badGroupName");
			return;
		}
		const names = customGroups(settings());
		if (names.includes(name)) {
			await tell("info.groupExists");
			return;
		}
		await set(customGroupsKey, [...names, name].join(","));
	};

	// the sources
	const paintSources = async () => {
		const holder = byId("settings-plugins-list");
		holder.replaceChildren(make("div", { text: "Loading…", style: "opacity:0.7" }));
		try {
			const sources = (await app.hooks.sources?.()) ?? (await app.api.connections.Sources()) ?? [];
			if (sources.length === 0) {
				holder.replaceChildren(make("div", { text: "(no sources)", style: "opacity:0.7" }));
				return;
			}
			holder.replaceChildren(...pluginGroups(sources, lists["settings.plugins"].groups).flatMap((group) => [
				make("div", { text: group.title, style: "font-weight:600;color:var(--fg-dim);margin-top:6px;border-bottom:1px solid var(--border-subtle)" }),
				...group.sources.map((source) => {
				const icon = make("div", { style: "flex:0 0 18px;display:inline-flex;align-items:center;justify-content:center" });
				const own = svgIcon(source.icon);
				if (own) {
					own.style.width = "16px";
					own.style.height = "16px";
					icon.appendChild(own);
				} else icon.appendChild(glyph(source.kind === "disk" ? "icon-disks" : source.kind === "archive" ? "icon-pack" : "icon-sftp"));
				const extensions = (source.extensions ?? []).join(", ");
				return make("div", { style: "display:flex;align-items:center;gap:8px;padding:4px 0" },
					icon,
					make("div", { text: `${source.kind.toUpperCase()} · ${source.title}`, style: "flex:0 0 180px;font-weight:600" }),
					make("div", { text: extensions || "—", title: extensions, style: "flex:0 0 200px;font-family:monospace;font-size:calc(11px * var(--text-scale));color:var(--fg-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }),
					make("div", { text: source.name + (source.readOnly ? " (read-only)" : ""), title: source.name, style: "flex:1 1 auto;font-family:monospace;color:var(--fg-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }));
				}),
			]));
		} catch (error) {
			holder.replaceChildren(make("div", { text: `Failed to load: ${error instanceof Error ? error.message : error}`, style: "color:var(--accent)" }));
		}
	};

	/** paint shows the settings as the workspace holds them; a field being typed in keeps what is typed. */
	const paint = () => {
		const typing = dialog.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement && document.activeElement.type === "text"
			? document.activeElement : null;
		theme.value = webTheme(app.workspace.state?.themes);
		for (const { select, key } of sizes) select.value = String(textSizeOf(settings()[key]));
		for (const program of programs) fillProgram(program);
		doubleClick.checked = settings()[doubleClickKey] === "true";
		deleteMode.value = settings()[DeleteModeKey] === DeleteForGood ? DeleteForGood : DeleteToTrash;
		for (const [group] of groups) {
			const field = byId<HTMLInputElement>(`settings-ft-${group}`);
			if (field !== typing) field.value = settings()[typeKey(group)] || defaults[group] || "";
		}
		if (!typing || !customRows.contains(typing)) paintCustom();
	};

	app.workspace.listen((changed) => {
		if (dialog.open && (changed.whole || changed.settings || changed.themes.has(webRenderer))) paint();
	});
	byId("settings-close").onclick = () => dialog.close();
	// the daemon's folders, on its machine, written from its home's "~"; one opens in a new tab of the active pane
	const folderButtons = [
		{ button: byId<HTMLButtonElement>("settings-config-folder"), of: (info: DaemonInfo) => info.config },
		{ button: byId<HTMLButtonElement>("settings-data-folder"), of: (info: DaemonInfo) => info.data },
	];
	const paintFolders = async () => {
		let info: DaemonInfo | null = null;
		try {
			info = await app.api.daemon.Info();
		} catch (error) {
			console.warn("daemon info:", error);
		}
		for (const { button, of } of folderButtons) {
			const place = info ? of(info) : undefined;
			button.textContent = place?.path ? tildePath(place.path, info!.home?.path ?? "") : "—";
			button.disabled = !place?.path;
			button.onclick = place?.path ? () => {
				const pane = app.workspace.state?.activePane || "left";
				app.workspace.apply({ openTab: { pane, place, index: -1, activate: true } }).then(() => dialog.close(), (error) => failed("Open the folder", error));
			} : null;
		}
	};

	app.hooks.showSettings = () => {
		paint();
		void paintSources();
		void paintFolders();
		if (!dialog.open) dialog.showModal();
	};
}
