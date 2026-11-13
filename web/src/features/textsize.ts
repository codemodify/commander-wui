// The text sizes (the owner, 2026-11-13): the interface's (menus, the file
// lists, dialogs, the status bar) and the terminals', each a percentage of
// the UI's own default, kept in the workspace per kind of renderer as
// "<renderer>.textSize" and "<renderer>.terminalTextSize" (the web's
// "web.textSize"), the way each renderer keeps its own theme: a page in a
// browser on another screen, or the desktop's window, sizes its own text.
// A terminal UI has neither: its text is the terminal emulator's. No DOM.

/** textSizes are the sizes Settings offers, percent, smallest first: 70 to 200 by 10. */
export const textSizes: readonly number[] = Array.from({ length: 14 }, (_, index) => 70 + index * 10);

/** defaultTextSize is the size of a setting not set: the UI's own text. */
export const defaultTextSize = 100;

/** The two settings, by kind of renderer ("{renderer}" in the contract). */
export const textSizeKey = (renderer: string) => `${renderer}.textSize`;
export const terminalTextSizeKey = (renderer: string) => `${renderer}.terminalTextSize`;

/** The page's own sizes at 100%, px: the body's text and the terminals'. */
export const interfaceBase = 13;
export const terminalBase = 13;

/** textSizeOf reads a setting: one of textSizes, else the default. */
export function textSizeOf(value: string | undefined): number {
	const size = Number(value);
	return textSizes.includes(size) ? size : defaultTextSize;
}

/** stepTextSize is the size a step from size goes to: larger (1), smaller (-1), within textSizes; 0 the default. */
export function stepTextSize(size: number, step: -1 | 0 | 1): number {
	if (step === 0) return defaultTextSize;
	const at = textSizes.indexOf(size);
	const index = at < 0 ? textSizes.indexOf(defaultTextSize) : at;
	return textSizes[Math.max(0, Math.min(textSizes.length - 1, index + step))]!;
}

/** textSizeSetting is a size as the workspace keeps it: "" for the default (the setting removed). */
export function textSizeSetting(size: number): string {
	return size === defaultTextSize ? "" : String(size);
}

/** textSizeLabel is a size as Settings shows it. */
export function textSizeLabel(size: number): string {
	return size === defaultTextSize ? `${size}% (default)` : `${size}%`;
}
