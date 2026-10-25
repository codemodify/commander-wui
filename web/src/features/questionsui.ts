// The questions of the workspace (workspace.state.questions), shown one at
// a time while any is asked: a conflict in the overwrite dialog (overwrite,
// overwrite all, skip, skip all, rename to a name, cancel), the others (a
// line, a secret, a yes or no, a link to visit and a code to give there) in
// a question dialog made here. The answer goes to Jobs.Answer; a question
// another client answered first vanishes, and its dialog closes silently.

import type { App } from "../app.ts";
import type { Answer, Question } from "../commanderapi.ts";
import { byId, glyph, make, messageOf, toast } from "./dom.ts";
import { askAnswer, conflictAnswer, next, view, type ConflictChoice } from "./questions.ts";
import { buttons } from "../uitable.ts";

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
	const ask = makeAskDialog();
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
		if (title) title.textContent = laid.title === "The target holds this already" ? "Overwrite?" : laid.title;
		byId("overwrite-body").textContent = laid.body;
		renameRow.style.display = "none";
		renameInput.value = laid.initial;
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
		setTimeout(() => byId("overwrite-overwrite").focus(), 0);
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
		setTimeout(() => (laid.field === "none" ? ask.ok : ask.field).focus(), 0);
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

/** makeAskDialog makes the question dialog, in the page's dialogs' look. */
function makeAskDialog(): AskDialog {
	const dialog = make("dialog");
	dialog.id = "question-dialog";
	dialog.dataset.ui = "question";
	const title = make("span", { text: "Question" });
	const close = make("button", { className: "dlg-x" }, glyph(buttons["question.x"].icon));
	close.type = "button";
	close.dataset.ui = "question.x";
	close.setAttribute("aria-label", "Close");
	const message = make("pre", { style: "margin:0 0 8px 0;font:inherit;font-size:12px;max-width:560px;white-space:pre-wrap;word-break:break-word" });
	const linkAnchor = make("a", { style: "color:var(--accent);word-break:break-all" });
	linkAnchor.target = "_blank";
	linkAnchor.rel = "noopener noreferrer";
	const link = make("div", { style: "margin:0 0 8px 0;font-size:12px" }, make("span", { text: "Open: ", style: "color:var(--fg-dim)" }), linkAnchor);
	const codeText = make("code", { style: "font-family:ui-monospace,Menlo,monospace;font-size:16px;font-weight:700;letter-spacing:1px;user-select:all;padding:2px 8px;border:1px solid var(--border-subtle);border-radius:3px;background:var(--input-bg)" });
	const copy = make("button", { className: "icon-btn", title: buttons["question.copyCode"].title }, glyph(buttons["question.copyCode"].icon));
	copy.type = "button";
	copy.dataset.ui = "question.copyCode";
	copy.onclick = () => {
		navigator.clipboard?.writeText(codeText.textContent ?? "").then(() => {
			copy.classList.add("active");
			setTimeout(() => copy.classList.remove("active"), 700);
		}).catch(() => {});
	};
	const code = make("div", { style: "display:flex;align-items:center;gap:8px;margin:0 0 8px 0;font-size:12px" }, make("span", { text: "Code:", style: "color:var(--fg-dim)" }), codeText, copy);
	const field = make("input");
	field.dataset.ui = "question.answer";
	field.autocomplete = "off";
	field.style.width = "100%";
	const ok = make("button", { className: "primary", text: buttons["question.ok"].text });
	ok.type = "submit";
	ok.dataset.ui = "question.ok";
	const cancel = make("button", { className: "cancel", text: buttons["question.cancel"].text });
	cancel.type = "button";
	cancel.dataset.ui = "question.cancel";
	const form = make("form", {},
		make("div", { className: "dlg-body", style: "min-width:380px" }, message, link, code, field),
		make("div", { className: "dlg-footer" }, ok, cancel));
	dialog.append(make("div", { className: "dlg-header" }, title, close), form);
	document.body.appendChild(dialog);
	return { dialog, form, title, message, link, linkAnchor, code, codeText, field, ok, cancel };
}
