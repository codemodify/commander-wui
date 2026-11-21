// Jobs as the page shows them: the progress dialog of one job
// (#op-progress-dialog), the operations queue (F9, #ops-queue-dialog) with
// start, pause, resume, cancel and forget (Jobs.Control) and "Run all"
// (Alt+R), the footer's F9 label and activity dots, and a notice when a job
// the page watched fails.

import type { App } from "../app.ts";
import type { Job } from "../commanderapi.ts";
import { failed } from "../dialogs.ts";
import { displayOf } from "./display.ts";
import { byId, glyph, make, toast, uiButton } from "./dom.ts";
import { lists, rowButtons } from "../uitable.ts";
import {
	active, describe, ended, failureText, kindIcon, kindLabel, phaseLabel, queued, shown, verb, waiting,
} from "./jobsmodel.ts";

/** initJobs sets showJobs and showJob. */
export function initJobs(app: App): void {
	const control = (id: string, action: string) =>
		app.api.jobs.Control({ id, action }).catch((error) => failed(`${action} the job`, error));

	// --- the progress dialog ---
	const dialog = byId<HTMLDialogElement>("op-progress-dialog");
	let following: string | null = null;
	const bar = (fill: string, label: string, value: number) => {
		byId(fill).style.width = `${value}%`;
		byId(label).textContent = `${value}%`;
	};
	/** asking tells whether a question is shown: the progress waits under none of it, it opens after. */
	const asking = () => !!document.querySelector("#overwrite-dialog[open], #question-dialog[open]");
	const paint = () => {
		if (!following) return;
		const job = app.workspace.job(following);
		if (!job) return;
		if (ended(job)) {
			following = null;
			if (dialog.open) dialog.close();
			return;
		}
		if (!dialog.open) {
			if (asking()) return;
			dialog.showModal();
		}
		const view = shown(job, app.progress.of(job.id));
		byId("op-progress-title").textContent = verb(job.kind, job.trash);
		byId("op-progress-file").textContent = view.file || " ";
		bar("op-progress-bar", "op-progress-pct", view.total);
		bar("op-progress-cur-bar", "op-progress-cur-pct", view.current);
		byId("op-progress-meta").textContent = view.meta || " ";
		const messages = byId("op-progress-messages");
		if (messages.textContent !== view.messages) {
			messages.textContent = view.messages;
			messages.scrollTop = messages.scrollHeight;
		}
	};
	const follow = (id: string) => {
		const job = app.workspace.job(id);
		if (job && ended(job)) return;
		following = id;
		bar("op-progress-bar", "op-progress-pct", 0);
		bar("op-progress-cur-bar", "op-progress-cur-pct", 0);
		byId("op-progress-messages").textContent = "";
		paint();
	};
	// the dialog's buttons act on the job this part follows (another part of the page may show it for its own)
	byId("op-progress-cancel").addEventListener("click", () => {
		if (following) void control(following, "cancel");
	});
	byId("op-progress-background").addEventListener("click", () => {
		if (following && dialog.open) dialog.close();
		following = null;
	});
	dialog.addEventListener("cancel", (event) => {
		if (!following) return;
		event.preventDefault();
		dialog.close();
		following = null;
	});
	dialog.addEventListener("close", () => (following = null));

	// --- the operations queue ---
	const queue = byId<HTMLDialogElement>("ops-queue-dialog");
	const body = byId("ops-queue-body");
	const runAll = byId<HTMLButtonElement>("ops-queue-run-all");
	const startAll = async () => {
		for (const job of app.workspace.state?.jobs ?? []) {
			if (job.phase === "queued") await control(job.id, "start");
		}
	};
	runAll.onclick = () => void startAll();
	queue.addEventListener("keydown", (event) => {
		if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === "r") {
			event.preventDefault();
			event.stopPropagation();
			void startAll();
		}
	});

	const row = (job: Job, last: boolean): HTMLElement => {
		const line = make("div", {
			style: `display:grid;grid-template-columns:24px 1fr 70px auto auto auto auto;gap:8px;padding:6px 8px;${last ? "" : "border-bottom:1px solid var(--border-subtle);"}font-size:calc(12px * var(--text-scale));align-items:center`,
		});
		line.dataset.job = job.id;
		const kind = make("span", { title: job.kind, style: "color:var(--accent);display:inline-flex;align-items:center;justify-content:center" }, glyph(kindIcon(job.kind)));
		const { what, where } = describe(job, (place) => displayOf(app.workspace.state, place));
		const text = make("span", { style: "display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden" });
		text.title = where ? `${what} → ${where}` : what;
		text.appendChild(make("span", { text: what, style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }));
		if (job.kind === "delete" && !job.trash) text.appendChild(glyph("icon-skull")); // for good
		else if (where) text.appendChild(make("span", { text: ` → ${where}`, style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }));
		if (job.pairing) {
			const pairing = app.workspace.state?.pairings.find((found) => found.id === job.pairing);
			text.appendChild(make("span", { text: ` (sync: ${pairing?.name || job.pairing})`, style: "color:var(--accent);font-size:calc(10px * var(--text-scale));white-space:nowrap;flex:0 0 auto" }));
		}
		const phase = make("span", { text: phaseLabel(job), style: "color:var(--fg-dim);font-size:calc(10px * var(--text-scale));text-transform:uppercase;letter-spacing:0.5px" });
		const messages = [...(job.failures ?? []), ...(job.error ? [job.error] : [])];
		if (messages.length > 0) {
			phase.appendChild(make("span", {
				text: `(${messages.length} msg${messages.length === 1 ? "" : "s"})`, title: messages.join("\n"),
				style: "margin-left:4px;color:var(--accent);font-size:calc(10px * var(--text-scale));cursor:default;text-transform:none",
			}));
		}
		const pause = make("span", { style: "display:inline-flex;align-items:center;justify-content:center;width:24px" });
		if (job.phase === "running") pause.appendChild(uiButton("opsQueue.pause", () => void control(job.id, "pause")));
		else if (job.phase === "paused" || job.resumable) pause.appendChild(uiButton("opsQueue.resume", () => void control(job.id, "resume")));
		let run: HTMLButtonElement;
		if (active(job) || job.phase === "paused") {
			run = uiButton("opsQueue.details", () => follow(job.id));
		} else {
			run = uiButton("opsQueue.run", () => void control(job.id, "start"));
			run.disabled = job.phase !== "queued";
		}
		const remove = ended(job)
			? uiButton("opsQueue.remove", () => void control(job.id, "forget"))
			: uiButton("opsQueue.cancel", () => void control(job.id, "cancel"));
		const type = make("span", {
			text: kindLabel(job),
			style: "color:var(--fg-dim);font-size:calc(10px * var(--text-scale));text-transform:uppercase;letter-spacing:0.5px;padding-left:6px;border-left:1px solid var(--border-subtle);min-width:46px;text-align:right",
		});
		// the row's buttons, in uitable.ts's lists' order
		const places: Record<string, HTMLElement> = { "opsQueue.pause": pause, "opsQueue.details": run, "opsQueue.remove": remove };
		line.append(kind, text, phase, ...rowButtons("opsQueue.jobs").map((ids) => places[ids[0]!]!), type);
		return line;
	};

	const paintQueue = () => {
		if (!queue.open) return;
		const jobs = queued(app.workspace.state?.jobs ?? []);
		runAll.disabled = !jobs.some((job) => job.phase === "queued");
		if (jobs.length === 0) {
			body.replaceChildren(make("div", { text: lists["opsQueue.jobs"].empty, style: "color:var(--fg-dim);font-size:calc(12px * var(--text-scale));padding:12px;text-align:center" }));
			return;
		}
		body.replaceChildren(...jobs.map((job, index) => row(job, index === jobs.length - 1)));
	};

	// --- the footer: "Ops Q (n)", and the dots of the jobs and the pairings at work ---
	const paintFooter = () => {
		const state = app.workspace.state;
		const jobs = state?.jobs ?? [];
		const busy = jobs.some(active);
		const syncing = (state?.pairings ?? []).some((pairing) => pairing.lastStatus === "running");
		const opsDot = document.querySelector<HTMLElement>('[data-key="F9"] .sb-dot');
		if (opsDot) {
			opsDot.classList.toggle("active", busy);
			opsDot.title = busy ? "Operations running" : "No operations running";
		}
		const syncDot = document.querySelector<HTMLElement>('[data-key="F10"] .sb-dot');
		if (syncDot) {
			syncDot.classList.toggle("active", syncing);
			syncDot.title = syncing ? "Sync job running" : "No sync job running";
		}
		const label = document.querySelector<HTMLElement>('[data-key="F9"] .sc-label');
		if (label) {
			const count = waiting(jobs);
			const text = count > 0 ? `Ops Q (${count})` : "Ops Q";
			// only a change: the footer's observer sees every write
			if (label.textContent !== text) label.textContent = text;
		}
	};

	// --- notices: a job seen running here that fails, or ends with failures ---
	const phases = new Map<string, string>();
	const notice = (changedWhole: boolean) => {
		const jobs = app.workspace.state?.jobs ?? [];
		for (const job of jobs) {
			const before = phases.get(job.id);
			phases.set(job.id, job.phase);
			if (changedWhole || before === undefined || before === job.phase || !ended(job)) continue;
			const text = failureText(job);
			if (text) toast(text, true);
		}
		const known = new Set(jobs.map((job) => job.id));
		for (const id of phases.keys()) if (!known.has(id)) phases.delete(id);
	};

	let pending = false;
	const repaint = () => {
		if (pending) return;
		pending = true;
		requestAnimationFrame(() => {
			pending = false;
			paint();
			paintQueue();
		});
	};
	app.progress.listen(() => {
		if (following) repaint();
	});
	app.workspace.listen((changed) => {
		if (changed.whole || changed.jobs || changed.pairings) {
			notice(changed.whole);
			repaint();
			paintFooter();
		}
	});
	// the panes build the footer's buttons: paint them once they are there
	new MutationObserver(paintFooter).observe(byId("shortcut-footer"), { childList: true, subtree: true });

	app.hooks.showJobs = () => {
		if (!queue.open) queue.showModal();
		paintQueue();
	};
	app.hooks.showJob = follow;
}
