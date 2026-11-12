// The shapes the contract's runner (runner_test.go, TestContract) and the
// UIs' drivers share: the session file a driver is handed, and the results
// file it writes. readme names them too; runner_test.go's session and
// results types are the same, in Go.

/** Session is what a driver is handed (CONTRACT_SESSION's file). */
export interface Session {
	/** daemon is commanderd's WebSocket URL; socket its unix socket. */
	daemon: string;
	socket: string;
	/** token is the file holding the token commanderd admits ws:// clients by (commanderd.token). */
	token: string;
	/** home is the sample home the daemon runs in; env the daemon's environment (HOME, XDG_*). */
	home: string;
	env: Record<string, string>;
	/** ports are the loopback ports a UI may listen on (the daemon has its own). */
	ports: number[];
	/** work is the run's folder; bin its built programs (commanderd, commander-plugins). */
	work: string;
	bin: Record<string, string>;
	/** reset is the command a driver runs before each scenario (argv); the daemon is up again when it ends with 0. */
	reset: string[];
}

/** Result is a scenario's outcome as a driver writes it. */
export interface Result {
	scenario: string;
	status: "pass" | "fail" | "skip";
	/** step is the failing step's index (0 the first); note says what went wrong, or why it was skipped. */
	step?: number;
	note?: string;
	ms?: number;
}

/** Results is a driver's results file (CONTRACT_RESULTS). */
export interface Results {
	ui: string;
	results: Result[];
	/**
	 * coverage is the contract's IDs the UI has and lacks; waiting, those of
	 * missing its repository lists as waiting on a goframework gap, by the
	 * gap's number. A missing ID not waiting fails the run.
	 */
	coverage?: { has: string[]; missing: string[]; waiting?: Record<string, number> };
}
