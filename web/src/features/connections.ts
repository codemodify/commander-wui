// The connections manager (the globe of each pane): a menu of what can be
// opened in the pane: the volumes of the daemon's machine, the SSH hosts
// (a terminal there, or its files as an SFTP connection), a local terminal,
// and each remote source with its saved connections (open, edit, remove),
// the targets it found by itself (S3's profiles) and "New connection…",
// which opens the editor (#plugin-config-dialog) built from the source's
// form. Secret fields go to SaveConnection's secrets, never to the options.

import type { App } from "../app.ts";
import type { Command, Connection, Field, Host, Place, SourceDescription, Volume } from "../commanderapi.ts";
import { onDisk } from "../places.ts";
import { ask, failed } from "../dialogs.ts";
import { byId, make, messageOf } from "./dom.ts";
import { humanSize } from "./format.ts";
import { localSession } from "../panes/rules.ts";
import { showMenu, type MenuItem } from "./menu.ts";
import { buttons, fill, item, menuItems, rightAction } from "../uitable.ts";
import {
	nameOf, newID, problem, remoteSources, save, saved, valuesOf, type Values,
} from "./connectionform.ts";

/** initConnections sets showConnections, and sources when the panes did not. */
export function initConnections(app: App): void {
	let cached: Promise<SourceDescription[]> | null = null;
	/** load asks the daemon for the sources again (their targets change), keeping the answer for sources(). */
	const load = (): Promise<SourceDescription[]> => {
		const loading = app.api.connections.Sources().then((sources) => sources ?? []);
		cached = loading;
		loading.catch(() => {
			if (cached === loading) cached = null;
		});
		return loading;
	};
	app.hooks.sources ??= () => cached ?? load();
	const sources = () => load().catch(() => app.hooks.sources?.() ?? []);

	/** goTo is the command showing a place in a pane: its folder tab goes there, a terminal tab gets a folder tab
	 * beside it. */
	const goTo = (pane: string, place: Place): Command => {
		const tab = app.workspace.activeTab(pane);
		return tab?.kind === "folder" ? { navigate: { tab: tab.id, place } } : { openTab: { pane, place, index: -1, activate: true } };
	};

	/** open shows a place in a pane, after the commands before (saving its connection: the daemon opens a
	 * connection saved by an earlier Apply only). */
	const open = async (pane: string, place: Place, before: Command[] = []) => {
		try {
			if (before.length > 0) await app.workspace.apply(...before);
			await app.workspace.apply(goTo(pane, place));
			app.hooks.focusPane?.(pane);
		} catch (error) {
			await failed("open", error);
		}
	};

	const openConnection = (pane: string, connection: Connection) => void open(pane, { connection: connection.id, path: "" });

	/** openNew saves a connection not saved yet and opens it, in one change. */
	const openNew = (pane: string, connection: Connection) => {
		const made = { ...connection, id: newID() };
		delete made.secrets;
		void open(pane, { connection: made.id, path: "" }, [{ saveConnection: { connection: made } }]);
	};

	const remove = async (connection: Connection) => {
		if (!(await ask("confirm.removeConnection", { name: connection.name }))) return;
		app.workspace.apply({ removeConnection: connection.id }).catch((error) => failed("remove the connection", error));
	};

	const sourceItems = (pane: string, source: SourceDescription): MenuItem[] => {
		const connections = (app.workspace.state?.connections ?? []).filter((connection) => connection.source === source.name);
		const items: MenuItem[] = connections.map((connection) => ({
			label: connection.name || nameOf(connection.location),
			subtitle: connection.location,
			title: connection.location,
			onClick: () => openConnection(pane, connection),
			rightActions: [
				{ ...rightAction("connections.edit"), onClick: () => void editor(pane, source, connection.id) },
				{ ...rightAction("connections.remove"), onClick: () => void remove(connection) },
			],
		}));
		const found = (source.targets ?? []).filter((target) => !saved(connections, source.name, target.location));
		if (found.length > 0) {
			if (items.length > 0) items.push({ separator: true });
			items.push({ label: "found", inert: true, header: true, disabled: true });
			for (const target of found) {
				items.push({ label: target.name || nameOf(target.location), subtitle: target.location, onClick: () => openNew(pane, { ...target, source: source.name }) });
			}
		}
		if (items.length > 0) items.push({ separator: true });
		items.push({ ...item("connectionSource", "newConnection"), onClick: () => void editor(pane, source, null) });
		return items;
	};

	/** hostItems are the SSH hosts: a click opens a terminal tab running ssh there, as int does (the owner,
	 * 2026-11-13: the old page's SSH hosts were terminals; their files are the SFTP source's, where the hosts are found
	 * connections). */
	const hostItems = (pane: string, hosts: Host[], local: boolean): MenuItem[] => {
		if (hosts.length === 0) return [{ label: "(no hosts in ~/.ssh/config)", disabled: true }];
		return hosts.map((host) => ({
			label: host.alias,
			subtitle: [host.user, host.hostName].filter(Boolean).join("@"),
			title: `${host.alias}: a terminal there (its files: the SFTP menu)`,
			onClick: () => app.hooks.openTerminal?.(pane, null, host.alias),
			rightActions: [
				{ ...rightAction("connections.internalTerminal"), onClick: () => app.hooks.openTerminal?.(pane, null, host.alias) },
				...(local ? [{
					...rightAction("connections.externalTerminal"),
					onClick: () => void app.api.desktop.Launch({ kind: "ssh", places: [], host: host.alias }).catch((error) => failed(`ssh ${host.alias}`, error)),
				}] : []),
			],
		}));
	};

	const volumeItems = (pane: string, volumes: Volume[]): MenuItem[] => {
		if (volumes.length === 0) return [{ label: "(none)", disabled: true }];
		return volumes.map((volume) => ({
			label: volume.label || volume.place.path,
			subtitle: volume.total ? `${humanSize(volume.free ?? 0)} free of ${humanSize(volume.total)}` : volume.place.path,
			title: volume.place.path,
			onClick: () => void open(pane, volume.place),
		}));
	};

	/** daemonLocal is GET /daemon.json's local: the daemon on this server's machine (false when not known). */
	const daemonLocal = async (): Promise<boolean> => {
		try {
			const response = await fetch("/daemon.json", { cache: "no-store", credentials: "same-origin", redirect: "manual" });
			return response.ok && ((await response.json()) as { local?: boolean }).local === true;
		} catch {
			return false;
		}
	};

	app.hooks.showConnections = async (pane, anchor) => {
		const [found, hosts, volumes, local] = await Promise.all([
			sources().catch(() => [] as SourceDescription[]),
			app.api.connections.Hosts().then((list) => list ?? []).catch(() => [] as Host[]),
			app.api.connections.Volumes().then((list) => list ?? []).catch(() => [] as Volume[]),
			daemonLocal(),
		]);
		const remote = remoteSources(found);
		const folder = app.workspace.activeTab(pane);
		const here = folder?.kind === "folder" && onDisk(folder.place) ? folder.place : null;
		const items: MenuItem[] = [
			...menuItems<"connections", MenuItem>("connections", {
				thisPC: { children: volumeItems(pane, volumes) },
				ssh: { children: hostItems(pane, hosts, localSession(location.hostname, local)) },
				localTerminal: { onClick: () => app.hooks.openTerminal?.(pane, here) },
			}, { separator: true }),
			{ separator: true },
			...remote.map((source): MenuItem => ({
				label: source.title,
				iconSvg: source.icon,
				icon: source.icon ? undefined : "icon-sftp",
				children: sourceItems(pane, source),
			})),
		];
		if (remote.length === 0) items.push({ label: "(no source plugins)", disabled: true });
		const rect = anchor.getBoundingClientRect();
		showMenu(rect.left, rect.bottom, items);
	};

	// --- the editor ---
	interface Draft {
		id: string;
		values: Values;
		saved: Connection | null;
		dirty: boolean;
	}
	const dialog = byId<HTMLDialogElement>("plugin-config-dialog");
	const list = byId("pcd-list-items");
	const form = byId("pcd-form");
	const error = byId("pcd-error");
	let state: { pane: string; source: SourceDescription; drafts: Draft[]; removed: string[]; selected: number | null } | null = null;

	const label = (draft: Draft) => draft.values.name?.trim() || nameOf(draft.values.location ?? "") || "(unnamed)";

	const paintList = () => {
		if (!state) return;
		const current = state;
		list.replaceChildren(...current.drafts.map((draft, index) => {
			const item = make("div", { className: "pcd-item" + (index === current.selected ? " selected" : ""), text: label(draft) });
			item.onclick = () => {
				current.selected = index;
				paintList();
				paintForm();
			};
			return item;
		}));
	};

	const input = (field: Field, draft: Draft): HTMLElement => {
		const value = draft.values[field.key] ?? "";
		const changed = (next: string) => {
			draft.values[field.key] = next;
			draft.dirty = true;
			if (field.key === "name" || field.key === "location") paintList();
		};
		if (field.kind === "boolean") {
			const box = make("input");
			box.type = "checkbox";
			box.checked = value === "true";
			box.style.cssText = "width:auto;justify-self:start";
			box.onchange = () => changed(box.checked ? "true" : "false");
			return box;
		}
		if (field.kind === "choice" && (field.choices ?? []).length > 0) {
			const select = make("select");
			for (const choice of ["", ...(field.choices ?? [])]) select.appendChild(Object.assign(make("option", { text: choice || "—" }), { value: choice }));
			select.value = value;
			select.onchange = () => changed(select.value);
			return select;
		}
		const text = make("input");
		text.type = field.kind === "secret" ? "password" : field.kind === "number" ? "number" : "text";
		text.autocomplete = field.kind === "secret" ? "new-password" : "off";
		text.value = value;
		text.placeholder = field.kind === "secret" && draft.saved?.secrets?.includes(field.key) ? "(saved; type to replace)" : field.placeholder ?? "";
		text.oninput = () => changed(text.value);
		return text;
	};

	const paintForm = () => {
		if (!state) return;
		const current = state;
		const draft = current.selected === null ? undefined : current.drafts[current.selected];
		if (!draft) {
			form.replaceChildren(make("div", { className: "pcd-form-empty" }, "Select an entry on the left, or click ", make("b", { text: "+ Add new" }), "."));
			return;
		}
		const fields: Field[] = [{ key: "name", label: "Name", kind: "text", placeholder: nameOf(draft.values.location ?? "") || current.source.title }, ...(current.source.form ?? [])];
		const rows: HTMLElement[] = [];
		for (const field of fields) {
			const title = make("label", { text: field.label });
			if (field.required) title.appendChild(make("span", { className: "pcd-req", text: "*" }));
			rows.push(make("div", { className: "pcd-field" }, title, input(field, draft)));
			if (field.help) rows.push(make("div", { className: "pcd-field-help", text: field.help }));
		}
		const del = make("button", { className: "pcd-delete", text: buttons["connectionEditor.deleteEntry"].text });
		del.type = "button";
		del.dataset.ui = "connectionEditor.deleteEntry";
		del.onclick = () => {
			if (draft.saved) current.removed.push(draft.saved.id);
			current.drafts.splice(current.drafts.indexOf(draft), 1);
			current.selected = current.drafts.length > 0 ? 0 : null;
			paintList();
			paintForm();
		};
		form.replaceChildren(...rows, del);
	};

	const editor = async (pane: string, source: SourceDescription, selectedID: string | null) => {
		const fields = source.form ?? [];
		const connections = (app.workspace.state?.connections ?? []).filter((connection) => connection.source === source.name);
		const drafts: Draft[] = connections.map((connection) => ({ id: connection.id, values: valuesOf(fields, connection), saved: connection, dirty: false }));
		let selected: number | null = drafts.length > 0 ? 0 : null;
		if (selectedID) selected = Math.max(0, drafts.findIndex((draft) => draft.id === selectedID));
		else {
			drafts.push({ id: newID(), values: valuesOf(fields, null), saved: null, dirty: true });
			selected = drafts.length - 1;
		}
		state = { pane, source, drafts, removed: [], selected };
		const title = byId("pcd-title");
		title.textContent = fill(title.dataset.text ?? "", { source: source.title });
		byId("pcd-path").textContent = source.name;
		byId("pcd-open-external").style.display = "none";
		error.textContent = "";
		paintList();
		paintForm();
		if (!dialog.open) dialog.showModal();
		setTimeout(() => form.querySelector<HTMLInputElement>("input:not([type=checkbox])")?.focus(), 0);
	};

	byId("pcd-add").addEventListener("click", () => {
		if (!state) return;
		state.drafts.push({ id: newID(), values: valuesOf(state.source.form ?? [], null), saved: null, dirty: true });
		state.selected = state.drafts.length - 1;
		paintList();
		paintForm();
		setTimeout(() => form.querySelector<HTMLInputElement>("input")?.focus(), 0);
	});
	byId("pcd-cancel").addEventListener("click", () => dialog.close());
	dialog.addEventListener("close", () => (state = null));
	byId("pcd-save").addEventListener("click", async () => {
		if (!state) return;
		const current = state;
		error.textContent = "";
		const commands: Command[] = current.removed.map((id) => ({ removeConnection: id }));
		const made: string[] = [];
		for (const draft of current.drafts) {
			if (!draft.dirty) continue;
			const wrong = problem(current.source.form ?? [], draft.values);
			if (wrong) {
				error.textContent = `${label(draft)}: ${wrong}`;
				current.selected = current.drafts.indexOf(draft);
				paintList();
				paintForm();
				return;
			}
			commands.push({ saveConnection: save(draft.id, current.source, draft.values) });
			if (!draft.saved) made.push(draft.id);
		}
		if (commands.length === 0) {
			dialog.close();
			return;
		}
		try {
			await app.workspace.apply(...commands);
			dialog.close();
		} catch (failure) {
			error.textContent = messageOf(failure);
			return;
		}
		// a connection made from a pane's menu opens there
		if (made.length === 1) void open(current.pane, { connection: made[0]!, path: "" });
	});
}
