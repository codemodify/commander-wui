// Folder-sync pairings (F10): the manager (#sync-pairings-dialog) shows
// each pairing as a card (source, target, interval, last and next run,
// status) with run now (or pause, resume while its job runs), edit, remove
// and an enabled switch; the editor (#sync-pairing-dialog) sets the name,
// the interval and the excludes of a pairing of a folder into another.

import type { App } from "../app.ts";
import { other } from "../app.ts";
import type { Pairing, Place } from "../commanderapi.ts";
import { base } from "../places.ts";
import { ask, failed, tell } from "../dialogs.ts";
import { displayOf } from "./display.ts";
import { byId, make, uiButton } from "./dom.ts";
import { cardLines, fill, lists, rowButtons } from "../uitable.ts";
import { excludeFilter } from "./excludes.ts";

/** initPairings sets showPairings and newPairing. */
export function initPairings(app: App): void {
	const manager = byId<HTMLDialogElement>("sync-pairings-dialog");
	const records = byId("sync-pairings-records");
	const editor = byId<HTMLDialogElement>("sync-pairing-dialog");
	const filter = excludeFilter(byId("sync-pairing-filter"), () => app.workspace.state?.settings ?? {});
	const draft: { id: string; source: Place | null; target: Place | null } = { id: "", source: null, target: null };
	const display = (place: Place) => displayOf(app.workspace.state, place);

	const control = (id: string, action: string) =>
		app.api.jobs.Control({ id, action }).catch((error) => failed(`${action} the sync`, error));

	/** save saves a pairing, and tells whether it was. */
	const save = (pairing: Pairing): Promise<boolean> =>
		app.workspace.apply({ savePairing: pairing }).then(() => true, async (error) => {
			await failed("save the sync job", error);
			return false;
		});

	const edit = (pairing: Pairing | null, source: Place, target: Place, name: string) => {
		draft.id = pairing?.id ?? "";
		draft.source = source;
		draft.target = target;
		byId("sync-pairing-title").textContent = "Sync Job";
		byId<HTMLInputElement>("sync-pairing-name").value = name;
		for (const [id, place] of [["sync-pairing-source", source], ["sync-pairing-dest", target]] as const) {
			const shown = byId(id);
			shown.textContent = display(place) || "—";
			shown.title = shown.textContent;
		}
		byId<HTMLInputElement>("sync-pairing-interval").value = String(pairing?.every ?? 0);
		filter.reset(pairing?.excludes ?? []);
		editor.showModal();
		byId("sync-pairing-name").focus();
	};

	byId<HTMLFormElement>("sync-pairing-form").addEventListener("submit", (event) => {
		event.preventDefault();
		if (!draft.source || !draft.target) return;
		const current = app.workspace.state?.pairings.find((found) => found.id === draft.id);
		const every = Math.max(0, Math.min(1440, parseInt(byId<HTMLInputElement>("sync-pairing-interval").value || "0", 10) || 0));
		const pairing: Pairing = {
			id: draft.id,
			name: byId<HTMLInputElement>("sync-pairing-name").value.trim() || base(draft.source),
			source: draft.source,
			target: draft.target,
			every,
			excludes: filter.collect(),
			disabled: current?.disabled ?? false,
		};
		void save(pairing).then((saved) => saved && editor.close());
	});

	const card = (pairing: Pairing): HTMLElement => {
		const details = make("div", { className: "sp-details" });
		const every = pairing.every ?? 0;
		const interval = (every > 0 ? `every ${every} min` : "manual only") + (pairing.disabled ? " (disabled)" : "");
		const when = (iso: string | undefined) => (iso ? new Date(iso).toLocaleString() : "—");
		const status = pairing.lastStatus || "(none)";
		const statusClass = status === "ok" ? "ok" : status === "running" ? "running" : status.startsWith("failed") ? "failed" : "";
		const excludes = pairing.excludes ?? [];
		const values: Record<string, string> = {
			name: pairing.name || pairing.id,
			source: display(pairing.source),
			destination: display(pairing.target),
			interval,
			excludes: excludes.join(", "),
			lastRun: when(pairing.lastRun),
			nextRun: pairing.disabled || !every ? "—" : when(pairing.nextRun),
			status,
		};
		// the card's lines, as uitable.ts's lists lay them out
		for (const line of cardLines("syncJobs.jobs")) {
			if (line.shows === "hasExcludes" && excludes.length === 0) continue;
			const value = fill(line.text, values);
			const shown = make("span", { className: "val" + (line.text === "{status}" ? ` sp-status ${statusClass}` : ""), text: value, title: value });
			details.appendChild(make("div", { className: "sp-row" }, make("span", { className: "lbl", text: line.label }), shown));
		}
		const job = pairing.lastJob ? app.workspace.job(pairing.lastJob) : undefined;
		let run: HTMLButtonElement;
		if (job?.phase === "running" || job?.phase === "planning") {
			run = uiButton("syncJobs.pause", () => void control(job.id, "pause"), "primary icon-btn");
		} else if (job?.phase === "paused") {
			run = uiButton("syncJobs.resume", () => void control(job.id, "resume"), "primary icon-btn");
		} else {
			run = uiButton("syncJobs.runNow", () => {
				app.api.jobs.Start({ kind: "mirror", pairing: pairing.id }).then((id) => app.hooks.showJob?.(id))
					.catch((error) => failed("run the sync job", error));
			}, "primary icon-btn");
		}
		const editButton = uiButton("syncJobs.edit", () => edit(pairing, pairing.source, pairing.target, pairing.name));
		const remove = uiButton("syncJobs.remove", async () => {
			if (!(await ask("confirm.removeSync", { name: pairing.name || pairing.id }))) return;
			app.workspace.apply({ removePairing: pairing.id }).catch((error) => failed("remove the sync job", error));
		}, "icon-btn cancel");
		const box = make("input");
		box.type = "checkbox";
		box.checked = !pairing.disabled;
		box.addEventListener("change", () => {
			void save({ ...pairing, disabled: !box.checked }).then((saved) => saved || (box.checked = !box.checked));
		});
		box.dataset.ui = "syncJobs.enabled";
		const toggle = make("label", {
			className: "toggle-switch",
			title: pairing.disabled ? "disabled — click to resume scheduled runs" : "enabled — click to pause the scheduler for this job",
		}, box, make("span", { className: "slider" }));
		// the card's buttons, in uitable.ts's lists' order
		const places: Record<string, HTMLElement> = { "syncJobs.pause": run, "syncJobs.edit": editButton, "syncJobs.remove": remove, "syncJobs.enabled": toggle };
		const actions = rowButtons("syncJobs.jobs").map((ids) => places[ids[0]!]!);
		return make("div", { className: "sp-card" }, details, make("div", { className: "sp-actions" }, ...actions));
	};

	const paint = () => {
		if (!manager.open) return;
		const pairings = app.workspace.state?.pairings ?? [];
		if (pairings.length === 0) {
			records.replaceChildren(make("div", { className: "sp-empty", text: lists["syncJobs.jobs"].empty }));
			return;
		}
		records.replaceChildren(...pairings.map(card));
	};

	/** newFromPanes pairs the active pane's folder into the other pane's, as "sync to other pane…" did. */
	const newFromPanes = () => {
		const pane = app.workspace.state?.activePane || "left";
		const from = app.workspace.activeTab(pane);
		const to = app.workspace.activeTab(other(pane));
		if (from?.kind !== "folder" || to?.kind !== "folder") {
			void tell("info.syncNeedsFolders");
			return;
		}
		edit(null, from.place, to.place, base(from.place));
	};

	// the footer's New…: the old UI added them from a folder's menu only
	byId<HTMLButtonElement>("sync-pairings-new").onclick = newFromPanes;

	app.workspace.listen((changed) => {
		if (changed.whole || changed.pairings || changed.jobs) paint();
	});

	app.hooks.showPairings = () => {
		if (!manager.open) manager.showModal();
		paint();
	};
	app.hooks.newPairing = (source, target) => edit(null, source, target, base(source));

	if (location.hash === "#sync-jobs") {
		const once = app.workspace.listen((changed) => {
			if (!changed.whole) return;
			once();
			app.hooks.showPairings?.();
		});
	}
}
