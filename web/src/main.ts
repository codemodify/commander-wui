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

/** Version is the web renderer's. */
const Version = "0.1.0-dev";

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

	let workspace: Workspace | null = null;
	const connection = await connect({
		url,
		name: "web",
		version: Version,
		reconnect: true,
		events: jobsEvents({ [ProgressEvent]: (payload) => progress.update(payload) }),
		onConnected: () => {
			setStatus("connected", "Connected to commanderd");
			workspace?.attach();
		},
		onDisconnected: (error) => setStatus("disconnected", `Disconnected: ${error.message}; connecting again…`),
		report: (problem) => console.warn("commanderd:", problem),
	});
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

	workspace.listen((changed) => {
		if (changed.whole || changed.themes.has(webRenderer)) document.body.dataset.theme = webTheme(workspace!.state?.themes);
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
	console.error(error);
	const status = document.getElementById("status-dot");
	if (status) {
		status.dataset.state = "disconnected";
		status.title = `Could not connect to commanderd: ${error instanceof Error ? error.message : error}`;
	}
});
