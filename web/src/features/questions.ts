// The questions jobs and connections ask, as the page shows them one at a
// time, and the answers it sends (Jobs.Answer). No DOM here.

import type { Answer, Question } from "../commanderapi.ts";
import { baseName, conflictText } from "./format.ts";
import { say } from "../uitable.ts";

/** next is the question to show: the one shown while it is still asked, else the oldest; null when none is asked. */
export function next(questions: readonly Question[], showing: string | null): Question | null {
	if (showing) {
		const still = questions.find((question) => question.id === showing);
		if (still) return still;
	}
	let oldest: Question | null = null;
	for (const question of questions) {
		if (!oldest || question.asked < oldest.asked) oldest = question;
	}
	return oldest;
}

/** View is a question as the dialog lays it out. */
export interface View {
	/** dialog: "conflict" uses the overwrite dialog, "ask" the question dialog. */
	dialog: "conflict" | "ask";
	title: string;
	/** body is the text: the conflict's table, or the question's message. */
	body: string;
	/** link and code: a page to visit and a code to give there. */
	link: string;
	code: string;
	/** field is what the person types: none, a line, or a secret. */
	field: "none" | "text" | "secret";
	/** initial is the field's starting text (a conflict: the name, for a rename). */
	initial: string;
	/** ok and cancel label the buttons ("Yes"/"No" for a confirmation). */
	ok: string;
	cancel: string;
}

/** view lays a question out, in uitable.ts's prompts' words: the overwrite question's, the question dialog's. */
export function view(question: Question): View {
	const link = question.link ?? "";
	const code = question.code ?? "";
	if (question.kind === "conflict" && question.conflict) {
		const message = question.message ? `\n\n${question.message}` : "";
		return {
			dialog: "conflict", title: question.title || say("overwrite.conflict").title, body: conflictText(question.conflict) + message, link, code,
			field: "text", initial: baseName(question.conflict.path), ok: "Overwrite", cancel: "Cancel",
		};
	}
	const said = say(question.kind === "secret" ? "question.secret" : question.kind === "confirm" ? "question.confirm" : "question.text", { message: question.message ?? "" });
	return {
		dialog: "ask",
		title: question.title || said.title,
		body: said.text,
		link,
		code,
		field: question.kind === "secret" ? "secret" : question.kind === "text" ? "text" : "none",
		initial: "",
		ok: said.buttons["question.ok"] ?? "OK",
		cancel: said.buttons["question.cancel"] ?? "Cancel",
	};
}

/** The choices a conflict takes. */
export type ConflictChoice =
	| "overwrite" | "overwrite-all" | "skip" | "skip-all" | "rename" | "rename-auto" | "cancel"
	| "merge" | "merge-all" | "new-folder" | "new-folder-all";

/** folderConflict tells a folder's conflict (a folder onto a folder: merge or a new folder) from a file's. */
export function folderConflict(question: Question): boolean {
	return question.conflict?.from.kind === "folder" && question.conflict.existing.kind === "folder";
}

/** autoName is name numbered as the daemon's rename-auto names it (its places.AutoName): report-01.txt, a-01.tar.gz,
 * .bashrc-01; a folder's whole name. */
export function autoName(name: string, folder: boolean, number: number): string {
	let stem = name;
	let extension = "";
	if (!folder) {
		const compound = [".tar.gz", ".tar.xz", ".tar.bz2", ".tar.zst", ".tar.lz", ".tar.lz4", ".tar.lzma", ".tar.br", ".tar.z"]
			.find((one) => name.toLowerCase().endsWith(one) && name.length > one.length);
		const dot = name.lastIndexOf(".");
		extension = compound ? name.slice(name.length - compound.length) : dot >= 0 ? name.slice(dot) : "";
		stem = name.slice(0, name.length - extension.length);
		if (stem === "" || stem === ".") [stem, extension] = [name, ""];
	}
	return `${stem}-${String(number).padStart(2, "0")}${extension}`;
}

/** conflictAnswer answers a conflict; a rename carries the new name (null when it has none yet). */
export function conflictAnswer(question: string, choice: ConflictChoice, name = ""): Answer | null {
	if (choice === "rename") {
		const trimmed = name.trim();
		if (!trimmed) return null;
		return { question, choice, text: trimmed };
	}
	return { question, choice };
}

/** askAnswer answers a text, secret or confirm question: ok with what was typed (a secret as typed, a line
 * trimmed), or cancel. */
export function askAnswer(question: Question, ok: boolean, typed = ""): Answer {
	if (!ok) return { question: question.id, choice: "cancel" };
	if (question.kind === "text") return { question: question.id, choice: "ok", text: typed.trim() };
	if (question.kind === "secret") return { question: question.id, choice: "ok", text: typed };
	return { question: question.id, choice: "ok" };
}
