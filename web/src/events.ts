// The daemon's events, by hand until goframework's stub generator writes an
// API's events (commander's goframework-gaps.md #34): the names and payloads
// of commanderapi's ProgressEvent, as encoding/json writes them.

/** ProgressEvent carries JobProgress[], about ten times a second while jobs run. */
export const ProgressEvent = "commander.progress";

export interface JobProgress {
	id: string;
	filesDone: number;
	filesTotal: number;
	bytesDone: number;
	bytesTotal: number;
	/** rate is bytes a second; left seconds, 0 when unknown. */
	rate: number;
	left?: number;
	current?: FileProgress[] | null;
}

export interface FileProgress {
	path: string;
	done: number;
	size: number;
}
