// What the jobs' dialogs show of a job: its verb and icon, its phase, which
// jobs the queue lists, and a running job's progress as text. No DOM here.

import type { Job, JobProgress } from "../commanderapi.ts";
import { baseName, duration, humanSize, percent, rate } from "./format.ts";
import { say } from "../uitable.ts";

/** The phases a job ends in. */
export const endPhases: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);

/** ended tells whether a job is over. */
export function ended(job: Job): boolean {
	return endPhases.has(job.phase);
}

/** active tells whether a job is doing something or waiting on a person. */
export function active(job: Job): boolean {
	return job.phase === "planning" || job.phase === "running" || job.phase === "asking";
}

/** verb is the progress dialog's title for a job: "Copying…"; a delete to the trash "Moving to the trash…". */
export function verb(kind: string, trash = false): string {
	const verbs: Record<string, string> = {
		copy: "Copying", move: "Moving", delete: trash ? "Moving to the trash" : "Deleting", mirror: "Syncing", unpack: "Unpacking", pack: "Packing", download: "Downloading",
	};
	return say("opProgress.job", { Verbing: verbs[kind] ?? "Working" }).title;
}

/** kindLabel is the queue's type column: "copy", "sync" for a pairing's run, "trash" for a delete to the trash. */
export function kindLabel(job: Job): string {
	if (job.pairing || job.kind === "mirror") return "sync";
	if (job.kind === "delete" && job.trash) return "trash";
	return job.kind || "job";
}

/** kindIcon is the sprite's icon of a job's kind. */
export function kindIcon(kind: string): string {
	switch (kind) {
		case "copy":
		case "unpack":
			return "icon-copy";
		case "pack":
			return "icon-pack";
		case "move":
			return "icon-cut";
		case "delete":
			return "icon-trash";
		case "mirror":
			return "icon-sync";
		case "download":
			return "icon-download";
	}
	return "icon-file";
}

/** phaseLabel is a phase as the queue shows it ("asking" read "prompt" in the old UI). */
export function phaseLabel(job: Job): string {
	if (job.resumable && !ended(job)) return "interrupted";
	return job.phase === "asking" ? "prompt" : job.phase;
}

/** queued lists the jobs the queue shows: all but those done or cancelled, in the daemon's order. */
export function queued(jobs: readonly Job[]): Job[] {
	return jobs.filter((job) => job.phase !== "done" && job.phase !== "cancelled");
}

/** waiting counts the jobs waiting to be started. */
export function waiting(jobs: readonly Job[]): number {
	return jobs.filter((job) => job.phase === "queued").length;
}

/** describe is a job's what and where: "a.txt, b → /home/ana/backup", "a.txt" for a delete, the URL for a download. */
export function describe(job: Job, display: (place: Job["target"]) => string): { what: string; where: string } {
	const what = job.kind === "download" ? job.url ?? "" : (job.sources ?? []).map((place) => baseName(place.path) || place.path).join(", ");
	const where = job.kind === "delete" || !job.target ? "" : display(job.target);
	return { what, where };
}

/** Shown is what the progress dialog shows of a job. */
export interface Shown {
	/** file is the file being worked on, current its percent; total the whole job's. */
	file: string;
	current: number;
	total: number;
	/** meta: "1.0 MB / 4.0 MB · 3 / 10 files · 2.0 MB/s · 2s left"; messages the failures and the error. */
	meta: string;
	messages: string;
}

/** shown makes the progress dialog's view of a job from its state and its last progress. */
export function shown(job: Job, progress: JobProgress | undefined): Shown {
	const file = progress?.current?.[0];
	const parts: string[] = [];
	if (progress) {
		parts.push(`${humanSize(progress.bytesDone)} / ${humanSize(progress.bytesTotal)}`);
		parts.push(`${progress.filesDone} / ${progress.filesTotal} files`);
	} else if (job.phase === "planning" || job.phase === "queued") {
		parts.push(job.phase === "queued" ? "queued" : "counting…");
	}
	if (job.phase === "paused") parts.push("paused");
	else if (job.phase === "asking") parts.push("waiting for an answer");
	else if (progress) {
		const speed = rate(progress.rate);
		if (speed) parts.push(speed);
		const left = duration(progress.left);
		if (left) parts.push(`${left} left`);
	}
	const messages = [...(job.failures ?? [])];
	if (job.error) messages.push(job.error);
	return {
		file: file?.path ?? "",
		current: file ? percent(file.done, file.size) : 0,
		total: progress ? percent(progress.bytesTotal > 0 ? progress.bytesDone : progress.filesDone, progress.bytesTotal > 0 ? progress.bytesTotal : progress.filesTotal) : 0,
		meta: parts.join(" · "),
		messages: messages.join("\n"),
	};
}

/** failureText is what a page tells when a job it watched fails, or ends with failures; null when it went well. */
export function failureText(job: Job): string | null {
	const failures = job.failures ?? [];
	if (job.phase === "failed") {
		return `${job.kind} failed${job.error ? ": " + job.error : ""}` + (failures.length ? `\n${failures.join("\n")}` : "");
	}
	if (job.phase === "done" && failures.length > 0) {
		return `${job.kind} finished; ${failures.length} failed:\n${failures.join("\n")}`;
	}
	return null;
}
