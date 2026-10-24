// The quick viewer (Ctrl+Q): a file shown in the other pane's
// .quick-viewer, over its tabs and list. Text is read with Files.Read (4 MiB
// of a file on the disk, 1 MiB elsewhere) and shown as text, or, when it is
// not text, described by Files.Inspect; images and PDFs come from the web
// server's /files; Markdown is the daemon's HTML (Files.Markdown, safe to
// show).

import type { App } from "../app.ts";
import { other, panes } from "../app.ts";
import type { Place } from "../commanderapi.ts";
import { base, same } from "../places.ts";
import { displayOf } from "./display.ts";
import { byId, make, messageOf } from "./dom.ts";
import { humanSize } from "./format.ts";
import { decodeText, filesURL, kindOf, looksBinary, readLimit } from "./viewerkind.ts";

const kinds = ["binary", "qv-text", "qv-md", "qv-image", "qv-pdf", "qv-info"];

/** initViewer sets openViewer, closeViewer and cursorMoved (the open viewer follows the other pane's cursor). */
export function initViewer(app: App): void {
	/** shown is what each pane's viewer shows; its load is aborted when another replaces it. */
	const shown = new Map<string, { place: Place; control: AbortController }>();

	const close = (pane: string) => {
		const current = shown.get(pane);
		current?.control.abort();
		shown.delete(pane);
		const root = document.getElementById(`quick-viewer-${pane}`);
		if (root) root.hidden = true;
		const body = document.getElementById(`qv-body-${pane}`);
		if (body) {
			for (const media of Array.from(body.querySelectorAll<HTMLImageElement | HTMLEmbedElement>("img, embed"))) media.src = "";
			body.replaceChildren();
			body.classList.remove(...kinds);
		}
	};

	const display = (place: Place): string => displayOf(app.workspace.state, place);

	const show = async (pane: string, place: Place) => {
		close(pane);
		const control = new AbortController();
		shown.set(pane, { place, control });
		const live = () => !control.signal.aborted && shown.get(pane)?.control === control;
		const root = byId(`quick-viewer-${pane}`);
		const title = byId(`qv-title-${pane}`);
		const meta = byId(`qv-meta-${pane}`);
		const body = byId(`qv-body-${pane}`);
		title.textContent = display(place);
		title.title = title.textContent;
		meta.textContent = "loading…";
		root.hidden = false;
		const name = base(place);
		const kind = kindOf(name);
		const size = async (): Promise<number | null> => {
			try {
				return (await app.api.files.Stat(place, { signal: control.signal })).size ?? 0;
			} catch {
				return null;
			}
		};

		if (kind === "image") {
			body.classList.add("qv-image");
			const image = make("img");
			image.alt = name;
			image.onload = () => {
				if (live()) meta.textContent = `${image.naturalWidth}×${image.naturalHeight}`;
			};
			image.onerror = () => {
				if (live()) meta.textContent = "load failed";
			};
			image.src = filesURL(place);
			body.appendChild(image);
			return;
		}
		if (kind === "pdf") {
			body.classList.add("qv-pdf");
			const embed = make("embed");
			embed.type = "application/pdf";
			embed.src = filesURL(place);
			body.appendChild(embed);
			meta.textContent = "PDF";
			return;
		}
		if (kind === "markdown") {
			body.classList.add("qv-md");
			try {
				const [html, bytes] = await Promise.all([app.api.files.Markdown(place, { signal: control.signal }), size()]);
				if (!live()) return;
				const inner = make("div", { className: "qv-md-inner" });
				inner.innerHTML = html; // the daemon's HTML, sanitized there
				for (const link of Array.from(inner.querySelectorAll("a[href]"))) {
					link.setAttribute("target", "_blank");
					link.setAttribute("rel", "noopener noreferrer");
				}
				body.appendChild(inner);
				meta.textContent = bytes === null ? "" : humanSize(bytes);
			} catch (error) {
				if (!live()) return;
				body.classList.add("binary");
				body.textContent = "Markdown: " + messageOf(error);
				meta.textContent = "";
			}
			return;
		}

		body.classList.add("qv-text");
		const pre = make("pre", { className: "qv-pre" });
		body.appendChild(pre);
		try {
			const limit = readLimit(place);
			const [stream, total] = await Promise.all([
				app.api.files.Read({ place, limit }, { signal: control.signal }),
				size(),
			]);
			const bytes = await stream.readAll();
			if (!live()) return;
			if (looksBinary(bytes)) {
				body.classList.remove("qv-text");
				pre.remove();
				await describe(place, body, meta, total ?? bytes.length, live);
				return;
			}
			pre.textContent = decodeText(bytes);
			body.scrollTop = 0;
			body.scrollLeft = 0;
			const whole = total ?? bytes.length;
			meta.textContent = whole > bytes.length ? `${humanSize(bytes.length)} of ${humanSize(whole)} — truncated` : humanSize(whole);
		} catch (error) {
			if (!live()) return;
			body.classList.add("binary");
			pre.textContent = "Read: " + messageOf(error);
			meta.textContent = "";
		}
	};

	/** describe shows a file that is not text: what file(1) would say of it. */
	const describe = async (place: Place, body: HTMLElement, meta: HTMLElement, bytes: number, live: () => boolean) => {
		body.classList.add("qv-info");
		const summary = make("div", { className: "qv-info-summary", text: "inspecting…" });
		const details = make("pre", { className: "qv-info-details" });
		body.appendChild(make("div", { className: "qv-info-card" }, summary, details));
		meta.textContent = humanSize(bytes);
		try {
			const inspection = await app.api.files.Inspect(place);
			if (!live()) return;
			summary.textContent = inspection.summary || "binary file";
			details.textContent = (inspection.details ?? []).join("\n");
		} catch (error) {
			if (!live()) return;
			summary.textContent = "binary file";
			details.textContent = "Inspect: " + messageOf(error);
		}
	};

	app.hooks.openViewer = (pane, place) => {
		const target = other(pane);
		const current = shown.get(target);
		// Ctrl+Q again on the file shown closes the viewer, as the old UI's toggle
		if (current && same(current.place, place)) {
			close(target);
			return;
		}
		void show(target, place);
	};

	app.hooks.cursorMoved = (pane, place) => {
		const target = other(pane);
		const current = shown.get(target);
		if (!place || !current || same(current.place, place)) return;
		// folders keep what is shown, as the old UI's viewer did
		app.api.files.Stat(place).then((entry) => {
			const kind = entry.kind === "link" ? entry.targetKind : entry.kind;
			if (kind === "folder" || shown.get(target) !== current) return;
			void show(target, place);
		}).catch(() => {});
	};

	app.hooks.closeViewer = (pane) => {
		if (!shown.has(pane)) return false;
		close(pane);
		return true;
	};

	for (const pane of panes) {
		document.getElementById(`qv-close-${pane}`)?.addEventListener("click", () => close(pane));
	}
}
