// A terminal tab's path row: the shell's folder, as commanderd follows it
// (TerminalState: Folder, Ready, History, HistoryIndex), and Back,
// Forward, Up and Refresh, which ask commanderd to type a cd into the
// shell (Terminals.Navigate). The daemon types only while the shell waits
// at its prompt with nothing typed on it (Ready); the buttons are dimmed
// otherwise. Refresh reads the folder again and types nothing.

import type { TerminalState } from "../commanderapi.ts";

/** The places Terminals.Navigate goes to (commanderapi's Navigate constants). */
export type TerminalTo = "back" | "forward" | "history" | "up" | "folder" | "refresh";

/** TerminalButtons tells which of the path row's buttons a terminal tab has enabled. */
export interface TerminalButtons {
	back: boolean;
	forward: boolean;
	up: boolean;
	refresh: boolean;
}

/** terminalButtons: Back, Forward and Up while the shell is ready and there is somewhere to go; Refresh until it exited. */
export function terminalButtons(state: TerminalState | null | undefined): TerminalButtons {
	if (!state || state.exited) return { back: false, forward: false, up: false, refresh: false };
	const ready = !!state.ready;
	const at = state.historyIndex ?? 0;
	const folder = state.folder ?? "";
	return {
		back: ready && at > 0,
		forward: ready && at < (state.history?.length ?? 0) - 1,
		up: ready && folder.startsWith("/") && folder !== "/",
		refresh: true,
	};
}

/** terminalFolder is the path row's text: the shell's folder, "—" while not known. */
export function terminalFolder(state: TerminalState | null | undefined): string {
	return state?.folder || "—";
}

/** terminalHistory lists where Back (behind) or Forward (ahead) go, the nearest first, with their history's index. */
export function terminalHistory(state: TerminalState | null | undefined, direction: "back" | "forward"): { index: number; folder: string }[] {
	const history = state?.history ?? [];
	const at = state?.historyIndex ?? 0;
	const steps: { index: number; folder: string }[] = [];
	if (direction === "back") for (let index = at - 1; index >= 0; index--) steps.push({ index, folder: history[index] });
	else for (let index = at + 1; index < history.length; index++) steps.push({ index, folder: history[index] });
	return steps;
}

/** terminalTarget is the folder CD into… takes the shell to: an absolute path as it is, another from the shell's folder;
 * null for nothing typed, or a relative path with no folder known. */
export function terminalTarget(folder: string | undefined, typed: string): string | null {
	const text = typed.trim();
	if (!text) return null;
	if (text.startsWith("/")) return text;
	if (!folder?.startsWith("/")) return null;
	return folder.replace(/\/+$/, "") + "/" + text;
}
