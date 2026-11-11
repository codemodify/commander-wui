// run is the contract's runner: it builds commanderd and the plugins the
// scenarios need from ../commander, starts the daemon on the sample home
// (fixture.ts), runs each UI's scenario driver that exists, and prints the
// matrix of scenarios by UI (pass, fail, skip, or no driver) and each UI's
// coverage of the contract when its driver reports it. It exits 1 on any
// failure, and on an ID a UI's coverage misses that its repository does not
// list as waiting on a goframework gap. Every scenario starts clean: before each, the driver runs the
// session's reset, which stops the daemon, puts back a fresh copy of the
// sample home and an empty state, and starts the daemon again on the same
// address (readme: why).
//
// usage:
//   node contract/run.ts [--ui web,desktop,terminal] [--only name,name] [--port 50341] [--work dir] [--keep]
//   node contract/run.ts start [--port 50341] [--work dir]   (build, start the daemon, print the session file)
//   node contract/run.ts reset <session.json>                (a driver's reset)
//   node contract/run.ts stop <session.json>
//
// A UI's driver is called with its repository as the working folder:
//   web       node contract/drivers/web.ts                       (commander-wui)
//   desktop   go test -count=1 -run TestScenarios ./contract/... (commander-gui, when it has contract/)
//   terminal  go test -count=1 -run TestScenarios ./contract/... (commander-tui, when it has contract/)
// and the environment CONTRACT_SESSION (the session file), CONTRACT_RESULTS
// (the results file it writes), CONTRACT_SCENARIOS (the scenarios' folder),
// CONTRACT_FILE (contract.json), CONTRACT_UI, CONTRACT_ONLY (names, comma
// separated, or empty for all), CONTRACT_DAEMON (the daemon's WebSocket URL),
// CONTRACT_HOME (the sample home). readme names the files' shapes.
//
// R27: this runner is commander's own harness for the daemon + contract +
// three-UI shape, until goframework has one (app-requests.md).

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeHome } from "./fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const wui = resolve(here, "..");
const codemodify = resolve(wui, "..");

/** Session is what a driver is handed (CONTRACT_SESSION's file). */
export interface Session {
	/** daemon is commanderd's WebSocket URL; socket its unix socket. */
	daemon: string;
	socket: string;
	/** home is the sample home the daemon runs in; env the daemon's environment (HOME, XDG_*). */
	home: string;
	env: Record<string, string>;
	/** ports are the loopback ports a UI may listen on (the daemon has its own). */
	ports: number[];
	/** work is the run's folder; bin its built programs (commanderd). */
	work: string;
	bin: Record<string, string>;
	/** reset is the command a driver runs before each scenario (argv). */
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
	 * gap's number (commander/goframework-gaps.md). A missing ID not waiting
	 * fails the run.
	 */
	coverage?: { has: string[]; missing: string[]; waiting?: Record<string, number> };
}

const uis = ["web", "desktop", "terminal"] as const;
type UI = (typeof uis)[number];

/** driver is how a UI's driver is called, or null when its repository has none yet. */
function driver(ui: UI): { cwd: string; argv: string[] } | null {
	if (ui === "web") return { cwd: wui, argv: [process.execPath, join(wui, "contract", "drivers", "web.ts")] };
	const repo = join(codemodify, ui === "desktop" ? "commander-gui" : "commander-tui");
	if (!existsSync(join(repo, "contract"))) return null;
	return { cwd: repo, argv: ["go", "test", "-count=1", "-run", "TestScenarios", "./contract/..."] };
}

/** goEnv is the go commands' environment: offline, caches in the work folder unless set. */
function goEnv(work: string): NodeJS.ProcessEnv {
	return {
		...process.env,
		GOPROXY: "off", GOFLAGS: "",
		GOCACHE: process.env.GOCACHE || join(work, "gocache"),
		GOTMPDIR: process.env.GOTMPDIR || work,
	};
}

function build(work: string, plugins: string[]): Record<string, string> {
	const bin: Record<string, string> = { commanderd: join(work, "bin", "commanderd") };
	const commander = join(codemodify, "commander");
	const run = (args: string[]) => {
		const done = spawnSync("go", args, { cwd: commander, env: goEnv(work), stdio: ["ignore", "inherit", "inherit"] });
		if (done.status !== 0) throw new Error(`go ${args.join(" ")} failed`);
	};
	console.log(`building commanderd and the plugins (${plugins.join(", ")}) from ${commander}`);
	run(["build", "-o", bin.commanderd!, "./daemon"]);
	// commander's sources are one program, linked once a source in the
	// plugins folder (goframework R29): a hard link, or a symbolic one
	const sources = join(work, "bin", "commander-plugins");
	run(["build", "-o", sources, "./plugins/commander-plugins"]);
	mkdirSync(join(work, "plugins"), { recursive: true });
	for (const plugin of plugins) {
		const link = join(work, "plugins", `commander-plugin-fs-${plugin}`);
		rmSync(link, { force: true });
		try { linkSync(sources, link); } catch { symlinkSync(sources, link); }
	}
	return bin;
}

/** runtimeDir is a folder for the daemon's socket short enough for a unix socket's path. */
function runtimeDir(work: string): string {
	const inWork = join(work, "run");
	if ((inWork + "/commander/commanderd.sock").length < 100) return inWork;
	return mkdtempSync(join(tmpdir().length < 40 ? tmpdir() : "/tmp", "cmdr-"));
}

function waitPort(port: number, ms: number): Promise<void> {
	const end = Date.now() + ms;
	return new Promise((done, fail) => {
		const attempt = () => {
			const socket = connect(port, "127.0.0.1");
			socket.once("connect", () => {
				socket.destroy();
				done();
			});
			socket.once("error", () => {
				socket.destroy();
				if (Date.now() > end) fail(new Error(`nothing listens on ${port}`));
				else setTimeout(attempt, 50);
			});
		};
		attempt();
	});
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function stopDaemon(session: Session): Promise<void> {
	const file = join(session.work, "daemon.pid");
	if (!existsSync(file)) return;
	const pid = Number(readFileSync(file, "utf8"));
	rmSync(file);
	if (!pid || !alive(pid)) return;
	process.kill(pid, "SIGTERM");
	for (let waited = 0; alive(pid) && waited < 5000; waited += 25) await new Promise((r) => setTimeout(r, 25));
	if (alive(pid)) process.kill(pid, "SIGKILL");
}

/** finish stops the daemon and takes away its socket's folder when it is not in the run's. */
async function finish(session: Session): Promise<void> {
	await stopDaemon(session);
	const runtime = session.env.XDG_RUNTIME_DIR!;
	if (!runtime.startsWith(session.work + "/")) rmSync(runtime, { recursive: true, force: true });
}

/** reset stops the daemon, puts back a fresh home and empty state, and starts the daemon. */
export async function reset(session: Session): Promise<void> {
	await stopDaemon(session);
	for (const dir of [session.home, session.env.XDG_STATE_HOME!, session.env.XDG_DATA_HOME!, session.env.XDG_CACHE_HOME!]) rmSync(dir, { recursive: true, force: true });
	cpSync(join(session.work, "fixture"), session.home, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
	for (const dir of [session.env.XDG_STATE_HOME!, session.env.XDG_DATA_HOME!, session.env.XDG_CACHE_HOME!, session.env.XDG_RUNTIME_DIR!]) mkdirSync(dir, { recursive: true });
	const log = openSync(join(session.work, "daemon.log"), "a");
	const daemon = spawn(session.bin.commanderd!, [], { env: session.env, cwd: session.home, detached: true, stdio: ["ignore", log, log] });
	daemon.unref();
	writeFileSync(join(session.work, "daemon.pid"), String(daemon.pid));
	await waitPort(Number(new URL(session.daemon).port), 10000);
}

/** start makes a run's folder, builds, writes the session and starts the daemon. */
async function start(work: string, port: number): Promise<Session> {
	mkdirSync(work, { recursive: true });
	const bin = build(work, ["zip"]);
	const fixture = join(work, "fixture");
	rmSync(fixture, { recursive: true, force: true });
	makeHome(fixture);
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: join(work, "home"),
		XDG_CONFIG_HOME: join(work, "config"),
		XDG_STATE_HOME: join(work, "state"),
		XDG_DATA_HOME: join(work, "data"),
		XDG_CACHE_HOME: join(work, "cache"),
		XDG_RUNTIME_DIR: runtimeDir(work),
		SHELL: "/bin/sh",
		LANG: "C.UTF-8",
		TERM: "xterm-256color",
		// no DISPLAY, WAYLAND_DISPLAY or D-Bus: a program the daemon launches finds no desktop to open on
	};
	const ports = Array.from({ length: 8 }, (_, index) => port + 1 + index);
	const socket = join(env.XDG_RUNTIME_DIR!, "commander", "commanderd.sock");
	mkdirSync(join(env.XDG_CONFIG_HOME!, "commander"), { recursive: true });
	writeFileSync(join(env.XDG_CONFIG_HOME!, "commander", "commanderd.json"), JSON.stringify({
		listen: [`unix://${socket}`, `ws://127.0.0.1:${port}/clients`],
		origins: ports.map((one) => `http://127.0.0.1:${one}`),
		plugins: [join(work, "plugins")],
		pluginsPoll: 0,
	}, null, "\t"));
	const session: Session = {
		daemon: `ws://127.0.0.1:${port}/clients`, socket, home: env.HOME!, env, ports, work, bin,
		reset: [process.execPath, fileURLToPath(import.meta.url), "reset", join(work, "session.json")],
	};
	writeFileSync(join(work, "session.json"), JSON.stringify(session, null, "\t"));
	await reset(session);
	return session;
}

function readSession(file: string): Session {
	return JSON.parse(readFileSync(file, "utf8")) as Session;
}

function runDriver(ui: UI, session: Session, only: string[]): Promise<Results | string> {
	const found = driver(ui);
	if (!found) return Promise.resolve("no driver");
	const results = join(session.work, `results-${ui}.json`);
	rmSync(results, { force: true });
	const env: NodeJS.ProcessEnv = {
		...(ui === "web" ? process.env : goEnv(session.work)),
		CONTRACT_SESSION: join(session.work, "session.json"),
		CONTRACT_RESULTS: results,
		CONTRACT_SCENARIOS: join(here, "scenarios"),
		CONTRACT_FILE: join(here, "contract.json"),
		CONTRACT_UI: ui,
		CONTRACT_ONLY: only.join(","),
		CONTRACT_DAEMON: session.daemon,
		CONTRACT_HOME: session.home,
	};
	console.log(`\n== ${ui}: ${found.argv.join(" ")}  (in ${found.cwd})`);
	return new Promise((done) => {
		const child: ChildProcess = spawn(found.argv[0]!, found.argv.slice(1), { cwd: found.cwd, env, stdio: ["ignore", "inherit", "inherit"] });
		child.on("exit", (code) => {
			if (!existsSync(results)) return done(`driver exited ${code} without results`);
			try {
				done(JSON.parse(readFileSync(results, "utf8")) as Results);
			} catch (error) {
				done(`unreadable results: ${error}`);
			}
		});
	});
}

/** scenarioNames are the scenarios' names, in file order. */
function scenarioNames(): string[] {
	return readdirSync(join(here, "scenarios")).filter((name) => name.endsWith(".json") && !name.startsWith("_")).sort().map((name) => name.slice(0, -5));
}

function matrix(names: string[], outcomes: Map<UI, Results | string>, chosen: UI[]): boolean {
	let failed = false;
	const width = Math.max(10, ...names.map((name) => name.length));
	const cell = 13;
	console.log("\n" + "scenario".padEnd(width) + "  " + chosen.map((ui) => ui.padEnd(cell)).join(""));
	for (const name of names) {
		let line = name.padEnd(width) + "  ";
		for (const ui of chosen) {
			const outcome = outcomes.get(ui);
			let shown: string;
			if (typeof outcome === "string") shown = outcome === "no driver" ? "no driver" : "error";
			else {
				const result = outcome?.results.find((found) => found.scenario === name);
				shown = result ? result.status + (result.status === "fail" && result.step !== undefined ? ` @${result.step}` : "") : "missing";
				if (result?.status === "fail" || !result) failed = true;
			}
			line += shown.padEnd(cell);
		}
		console.log(line);
	}
	for (const ui of chosen) {
		const outcome = outcomes.get(ui);
		if (typeof outcome === "string") {
			if (outcome !== "no driver") failed = true;
			console.log(`${ui}: ${outcome}`);
			continue;
		}
		for (const result of outcome?.results ?? []) {
			if (result.status !== "pass" && result.note) console.log(`${ui} ${result.scenario} ${result.status}${result.step !== undefined ? ` at step ${result.step}` : ""}: ${result.note}`);
		}
		if (outcome?.coverage) {
			const { has, missing, waiting = {} } = outcome.coverage;
			const lacking = missing.filter((id) => waiting[id] === undefined);
			const gaps = new Map<number, string[]>();
			for (const id of missing) if (waiting[id] !== undefined) gaps.set(waiting[id]!, [...(gaps.get(waiting[id]!) ?? []), id]);
			const waits = [...gaps].sort(([a], [b]) => a - b).map(([gap, ids]) => `; waiting on goframework #${gap}: ${ids.length} (${ids.join(", ")})`).join("");
			console.log(`${ui} coverage: ${has.length} of ${has.length + missing.length} contract IDs${waits}${lacking.length ? `; missing: ${lacking.join(", ")}` : ""}`);
			if (lacking.length) failed = true;
		}
	}
	return !failed;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	if (args[0] === "reset" || args[0] === "stop") {
		const session = readSession(args[1]!);
		if (args[0] === "reset") await reset(session);
		else await finish(session);
		return;
	}
	const option = (name: string) => {
		const at = args.indexOf(name);
		return at >= 0 ? args[at + 1] : undefined;
	};
	if (args[0] === "start") {
		const work = resolve(option("--work") ?? mkdtempSync(join(tmpdir(), "commander-contract-")));
		const session = await start(work, Number(option("--port") ?? process.env.CONTRACT_PORT ?? 50341));
		console.log(join(session.work, "session.json"));
		return;
	}
	const chosen = (option("--ui")?.split(",") ?? [...uis]) as UI[];
	const only = option("--only")?.split(",").filter(Boolean) ?? [];
	const port = Number(option("--port") ?? process.env.CONTRACT_PORT ?? 50341);
	const work = resolve(option("--work") ?? process.env.CONTRACT_WORK ?? mkdtempSync(join(tmpdir(), "commander-contract-")));
	const session = await start(work, port);
	console.log(`daemon ${session.daemon}; home ${session.home}; work ${work}`);
	const outcomes = new Map<UI, Results | string>();
	try {
		for (const ui of chosen) outcomes.set(ui, await runDriver(ui, session, only));
	} finally {
		await finish(session);
		if (!args.includes("--keep")) {
			for (const dir of ["home", "fixture", "state", "data", "cache"]) rmSync(join(work, dir), { recursive: true, force: true });
		}
	}
	const names = scenarioNames().filter((name) => only.length === 0 || only.includes(name));
	const ok = matrix(names, outcomes, chosen);
	process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
