// The programs the daemon launches are settings holding a JSON array, the
// program and its arguments, with {path}, {path2} and {folder} standing for
// the places ("launch.editor": ["code", "--goto", "{path}"]). People type
// them as a command line; these turn one into the other. No DOM here.

/** parseCommandLine splits a command line into arguments as a POSIX shell would: spaces separate, single quotes
 * keep everything, double quotes keep all but \" and \\, a backslash escapes outside quotes. It throws on an
 * unclosed quote. */
export function parseCommandLine(line: string): string[] {
	const argv: string[] = [];
	let current = "";
	let started = false;
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (quote === "'") {
			if (c === "'") quote = null;
			else current += c;
			continue;
		}
		if (quote === '"') {
			if (c === '"') quote = null;
			else if (c === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) current += line[++i];
			else current += c;
			continue;
		}
		if (c === "'" || c === '"') {
			quote = c;
			started = true;
		} else if (c === "\\" && i + 1 < line.length) {
			current += line[++i];
			started = true;
		} else if (/\s/.test(c)) {
			if (started) argv.push(current);
			current = "";
			started = false;
		} else {
			current += c;
			started = true;
		}
	}
	if (quote) throw new Error(`the command line has an unclosed ${quote}`);
	if (started) argv.push(current);
	return argv;
}

/** quoteArgument quotes an argument only when a shell would split or expand it. */
export function quoteArgument(argument: string): string {
	if (argument === "") return "''";
	if (/^[A-Za-z0-9_@%+=:,./{}~-]+$/.test(argument)) return argument;
	return "'" + argument.replace(/'/g, `'\\''`) + "'";
}

/** formatCommandLine writes arguments as a command line parseCommandLine reads back. */
export function formatCommandLine(argv: readonly string[]): string {
	return argv.map(quoteArgument).join(" ");
}

/** parseArgvSetting reads a launch setting: its arguments, or null when it is empty or not a JSON array of strings. */
export function parseArgvSetting(value: string | undefined): string[] | null {
	if (!value) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === "string")) return parsed;
	} catch {
		// not JSON: not a setting this page wrote
	}
	return null;
}

/** argvSetting turns a command line into a launch setting's value ("" for an empty line, which removes it). */
export function argvSetting(line: string): string {
	const argv = parseCommandLine(line.trim());
	return argv.length === 0 ? "" : JSON.stringify(argv);
}

/** parseChoices reads a list of command lines kept as a JSON array of strings; fallback when there is none. */
export function parseChoices(value: string | undefined, fallback: readonly string[]): string[] {
	if (value) {
		try {
			const parsed: unknown = JSON.parse(value);
			if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "");
		} catch {
			// a list this page did not write: the defaults
		}
	}
	return [...fallback];
}

/** shellQuote quotes a path for pasting into a shell. */
export function shellQuote(text: string): string {
	if (!text) return "";
	if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
	return "'" + text.replace(/'/g, `'\\''`) + "'";
}
