// The questions of the workspace (workspace.state.questions), shown one at
// a time while any is asked: a conflict in the overwrite dialog (overwrite,
// overwrite all, skip, skip all, rename to a name, cancel), the others (a
// line, a secret, a yes or no, a link to visit and a code to give there) in
// the question dialog (#question-dialog). The answer goes to Jobs.Answer; a question
// another client answered first vanishes, and its dialog closes silently.

import type { App } from "../app.ts";
import type { Answer, Question } from "../commanderapi.ts";
import { byId, make, messageOf, toast } from "./dom.ts";
import { askAnswer, conflictAnswer, folderConflict, next, view, type ConflictChoice } from "./questions.ts";

interface Showing {
	id: string;
	dialog: HTMLDialogElement;
	/** fallback answers a dialog closed without one (Esc, the X): skip a conflict, cancel the others. */
	fallback: Answer;
	settled: boolean;
}

/** initQuestions follows the workspace's questions. */
export function initQuestions(app: App): void {
	const conflictDialog = byId<HTMLDialogElement>("overwrite-dialog");
	const ask = askDialog();
	const answered = new Set<string>();
	let showing: Showing | null = null;

	const settle = (answer: Answer | null) => {
		const current = showing;
		if (!current || current.settled) return;
		current.settled = true;
		showing = null;
		if (current.dialog.open) current.dialog.close();
		if (answer) {
			answered.add(answer.question);
			app.api.jobs.Answer(answer).catch((error) => {
				answered.delete(answer.question);
				// answered elsewhere first: the question is gone, nothing to tell
				if (app.workspace.questions().some((question) => question.id === answer.question)) toast(`Answer: ${messageOf(error)}`, true);
				sync();
			});
		}
		queueMicrotask(sync);
	};

	for (const dialog of [conflictDialog, ask.dialog]) {
		dialog.addEventListener("cancel", (event) => {
			if (showing?.dialog !== dialog) return;
			event.preventDefault();
			settle(showing.fallback);
		});
		dialog.addEventListener("close", () => {
			if (showing?.dialog === dialog && !showing.settled) settle(showing.fallback);
		});
	}

	const showConflict = (question: Question) => {
		const laid = view(question);
		const renameRow = byId("overwrite-rename-row");
		const renameInput = byId<HTMLInputElement>("overwrite-rename-input");
		const title = conflictDialog.querySelector(".dlg-header span");
		if (title) title.textContent = laid.title === "The target holds this already" ? "Overwrite?" : laid.title === "The target holds this folder already" ? "Folder exists" : laid.title;
		byId("overwrite-body").textContent = laid.body;
		renameRow.style.display = "none";
		renameInput.value = laid.initial;
		const folder = folderConflict(question);
		for (const button of conflictDialog.querySelectorAll<HTMLElement>("[data-shows=folderConflict]")) button.hidden = !folder;
		for (const button of conflictDialog.querySelectorAll<HTMLElement>("[data-shows=fileConflict]")) button.hidden = folder;
		const choose = (choice: ConflictChoice) => () => {
			if (choice === "rename") {
				if (renameRow.style.display === "none") {
					renameRow.style.display = "block";
					renameInput.focus();
					const dot = renameInput.value.lastIndexOf(".");
					renameInput.setSelectionRange(0, dot > 0 ? dot : renameInput.value.length);
					return;
				}
				const answer = conflictAnswer(question.id, "rename", renameInput.value);
				if (answer) settle(answer);
				return;
			}
			settle(conflictAnswer(question.id, choice));
		};
		const buttons: [string, ConflictChoice][] = [
			["overwrite-overwrite", "overwrite"], ["overwrite-overwrite-all", "overwrite-all"], ["overwrite-rename", "rename"],
			["overwrite-rename-auto", "rename-auto"], ["overwrite-merge", "merge"], ["overwrite-merge-all", "merge-all"],
			["overwrite-new-folder", "new-folder"], ["overwrite-new-folder-all", "new-folder-all"],
			["overwrite-skip", "skip"], ["overwrite-skip-all", "skip-all"], ["overwrite-cancel", "cancel"],
		];
		for (const [id, choice] of buttons) byId<HTMLButtonElement>(id).onclick = choose(choice);
		renameInput.onkeydown = (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			choose("rename")();
		};
		showing = { id: question.id, dialog: conflictDialog, fallback: { question: question.id, choice: "skip" }, settled: false };
		conflictDialog.showModal();
		// a folder's Merge (it loses nothing), a file's Skip, not Overwrite (R211: the prompt's default)
		setTimeout(() => byId(folder ? "overwrite-merge" : "overwrite-skip").focus(), 0);
	};

	const showAsk = (question: Question) => {
		const laid = view(question);
		ask.title.textContent = laid.title;
		ask.message.textContent = laid.body;
		ask.message.hidden = !laid.body;
		ask.link.style.display = laid.link ? "block" : "none";
		ask.linkAnchor.href = laid.link || "about:blank";
		ask.linkAnchor.textContent = laid.link;
		ask.code.style.display = laid.code ? "flex" : "none";
		ask.codeText.textContent = laid.code;
		ask.field.hidden = laid.field === "none";
		ask.field.type = laid.field === "secret" ? "password" : "text";
		ask.field.value = laid.initial;
		ask.ok.textContent = laid.ok;
		ask.cancel.textContent = laid.cancel;
		ask.form.onsubmit = (event) => {
			event.preventDefault();
			settle(askAnswer(question, true, ask.field.value));
		};
		ask.cancel.onclick = () => settle(askAnswer(question, false));
		showing = { id: question.id, dialog: ask.dialog, fallback: askAnswer(question, false), settled: false };
		ask.dialog.showModal();
		// a yes that loses something (a host's key replaced): the keys on No (R211)
		setTimeout(() => (laid.field !== "none" ? ask.field : question.cancelFirst ? ask.cancel : ask.ok).focus(), 0);
	};

	const sync = () => {
		const asked = app.workspace.questions().filter((question) => !answered.has(question.id));
		const known = new Set(app.workspace.questions().map((question) => question.id));
		for (const id of answered) if (!known.has(id)) answered.delete(id);
		const question = next(asked, showing?.id ?? null);
		if (showing && question?.id !== showing.id) {
			// answered elsewhere: close without answering
			const gone = showing;
			gone.settled = true;
			showing = null;
			if (gone.dialog.open) gone.dialog.close();
		}
		if (!question || showing) return;
		if (view(question).dialog === "conflict") showConflict(question);
		else showAsk(question);
	};

	app.workspace.listen((changed) => {
		if (changed.whole || changed.questions) sync();
	});
}

interface AskDialog {
	dialog: HTMLDialogElement;
	form: HTMLFormElement;
	title: HTMLElement;
	message: HTMLElement;
	link: HTMLElement;
	linkAnchor: HTMLAnchorElement;
	code: HTMLElement;
	codeText: HTMLElement;
	field: HTMLInputElement;
	ok: HTMLButtonElement;
	cancel: HTMLButtonElement;
}

/** askDialog finds the question dialog index.html holds, and wires its copy button. */
function askDialog(): AskDialog {
	const dialog = byId<HTMLDialogElement>("question-dialog");
	const linkAnchor = make("a", { style: "color:var(--accent);word-break:break-all" });
	linkAnchor.target = "_blank";
	linkAnchor.rel = "noopener noreferrer";
	byId("question-link-slot").replaceWith(linkAnchor);
	const codeText = byId("question-code-text");
	const copy = byId<HTMLButtonElement>("question-copy");
	copy.onclick = () => {
		navigator.clipboard?.writeText(codeText.textContent ?? "").then(() => {
			copy.classList.add("active");
			setTimeout(() => copy.classList.remove("active"), 700);
		}).catch(() => {});
	};
	return {
		dialog, form: byId<HTMLFormElement>("question-form"), title: byId("question-title"), message: byId("question-message"),
		link: byId("question-link"), linkAnchor, code: byId("question-code"), codeText, field: byId<HTMLInputElement>("question-answer"),
		ok: byId<HTMLButtonElement>("question-ok"), cancel: byId<HTMLButtonElement>("question-cancel"),
	};
}
