// Everything beside the panes: terminals, the quick viewer, jobs and their
// questions, pairings, connections, settings, notes, downloads, compare,
// help. Each part sets the hooks it answers (app.hooks) and calls the
// panes' through them.

import type { App } from "../app.ts";
import { initConnections } from "./connections.ts";
import { initHeader } from "./header.ts";
import { initJobs } from "./jobs.ts";
import { initPairings } from "./pairings.ts";
import { initQuestions } from "./questionsui.ts";
import { initSettings } from "./settings.ts";
import { initTerminals } from "./terminals.ts";
import { initTrash } from "./trash.ts";
import { initViewer } from "./viewer.ts";

export function initFeatures(app: App): void {
	initConnections(app);
	initTerminals(app);
	initViewer(app);
	initJobs(app);
	initQuestions(app);
	initPairings(app);
	initSettings(app);
	initTrash(app);
	initHeader(app);
}
