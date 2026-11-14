// commander's web renderer: the page connects to commanderd (through the
// web server it came from, which passes the WebSocket on), attaches to the
// workspace, and shows it. The page's parts each get the App.

import { connect } from "app-client-typescript";
import { jobsEvents, newConnections, newDaemon, newDesktop, newFiles, newJobs, newTerminals, newWorkspace, ProgressEvent } from "./commanderapi.ts";
import { Progress, Views, type App } from "./app.ts";
import { Workspace } from "./workspace.ts";
import { wireCloseButtons } from "./dialogs.ts";
import { initPanes } from "./panes/panes.ts";
import { initFeatures } from "./features/features.ts";
import { webRenderer, webTheme } from "./features/themes.ts";
import { textSizeKey, textSizeOf } from "./features/textsize.ts";
import { forgetCharWidth } from "./panes/shared.ts";
import { askSignIn, initSession, sessionEnded } from "./features/session.ts";

/** Version is the web renderer's. */
const Version = "0.0.1";

async function main(): Promise<void> {
	await loadIconSprite();
	wireCloseButtons();
	const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/clients`;
	const progress = new Progress();
	const status = document.getElementById("status-dot");
	const setStatus = (state: "connected" | "disconnected", title: string) => {
		if (!status) return;
		status.dataset.state = state;
		status.title = title;
	};
	setStatus("disconnected", "Connecting…");

	// the session ended: no more dialling (before the first connection too), the connection closed
	const dialling = new AbortController();
	let connection: Awaited<ReturnType<typeof connect>> | null = null;
	const session = initSession(() => {
		dialling.abort();
		void connection?.close();
	});
	void askSignIn(session);

	let workspace: Workspace | null = null;
	connection = await connect({
		url,
		name: "web",
		version: Version,
		reconnect: true,
		signal: dialling.signal,
		events: jobsEvents({ [ProgressEvent]: (payload) => progress.update(payload) }),
		onConnected: () => {
			setStatus("connected", "Connected to commanderd");
			workspace?.attach();
		},
		onDisconnected: (error) => {
			if (sessionEnded()) return;
			setStatus("disconnected", `Disconnected: ${error.message}; connecting again…`);
			void session.check();
		},
		// a dial refused (the WebSocket's 401 once the session is gone) or failed: is the session over, or the server away?
		onStatus: (status) => {
			if (status.phase === "waiting") void session.check();
		},
		report: (problem) => console.warn("commanderd:", problem),
	});
	if (sessionEnded()) return;
	workspace = new Workspace(newWorkspace(connection));
	setStatus("connected", "Connected to commanderd");

	let captured = true;
	const app: App = {
		connection,
		api: {
			files: newFiles(connection),
			jobs: newJobs(connection),
			terminals: newTerminals(connection),
			connections: newConnections(connection),
			desktop: newDesktop(connection),
			daemon: newDaemon(connection),
		},
		workspace,
		views: new Views(),
		progress,
		hooks: {},
		keysCaptured: () => captured,
	};
	const captureButton = document.getElementById("capture-keys-btn");
	if (captureButton) {
		// "active" is the header toggles' lit state (index.html's .header-btn.toggle.active)
		const show = () => {
			captureButton.classList.toggle("active", captured);
			captureButton.setAttribute("aria-pressed", String(captured));
			captureButton.title = `Capture keys: ${captured ? "on" : "off (shortcuts pass through to the browser)"}`;
		};
		show();
		captureButton.addEventListener("click", () => {
			captured = !captured;
			show();
		});
	}

	// the interface's text size (Settings, Ctrl+= / Ctrl+- / Ctrl+0): index.html's
	// sizes are calc(… * var(--text-scale)); the lists measure their rows and
	// columns again
	let interfaceSize = 0;
	workspace.listen((changed) => {
		if (changed.whole || changed.themes.has(webRenderer)) document.body.dataset.theme = webTheme(workspace!.state?.themes);
		if (changed.whole || changed.settings) {
			const size = textSizeOf(workspace!.state?.settings?.[textSizeKey(webRenderer)]);
			if (size !== interfaceSize) {
				interfaceSize = size;
				document.documentElement.style.setProperty("--text-scale", String(size / 100));
				forgetCharWidth();
				app.hooks.repaintPanes?.();
			}
		}
		if (changed.whole || changed.tabs.size > 0) app.views.keep(workspace!.state?.tabs.map((tab) => tab.id) ?? []);
	});
	initPanes(app);
	initFeatures(app);
	workspace.attach();
}

/** loadIconSprite puts the icons' sprite in the page, so <use href="#icon-…"> resolves. */
async function loadIconSprite(): Promise<void> {
	const holder = document.getElementById("icon-sprite");
	if (!holder) return;
	try {
		const response = await fetch("/icons.sprite.svg");
		if (response.ok) holder.innerHTML = await response.text();
	} catch (error) {
		console.warn("icons:", error);
	}
}

main().catch((error) => {
	if (sessionEnded()) return; // the dialling stopped as the session ended: the notice says it
	console.error(error);
	const status = document.getElementById("status-dot");
	if (status) {
		status.dataset.state = "disconnected";
		status.title = `Could not connect to commanderd: ${error instanceof Error ? error.message : error}`;
	}
});
