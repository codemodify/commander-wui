// session.ts on a stand-in page: the probe after a closed connection, and
// the ended notice; no Sign out (the owner, 2026-11-14).
import { test } from "node:test";
import assert from "node:assert/strict";

import { endedBy } from "./session.ts";

type Listener = () => void;

/** page puts a stand-in document, window and fetch in place, answering the probe with answer, and returns what the test reads. */
function page(answer: () => Promise<{ status: number; type: string }>) {
	const element = (hidden = false) => {
		const listeners: Listener[] = [];
		return { hidden, title: "", dataset: {} as Record<string, string>, listeners, addEventListener: (_: string, listener: Listener) => listeners.push(listener) };
	};
	const elements: Record<string, ReturnType<typeof element>> = {
		"session-ended": element(true), "status-dot": element(), "daemon-bar": element(),
	};
	const windowListeners: Record<string, Listener[]> = {};
	const fetched: { url: string; init: RequestInit }[] = [];
	const globals = globalThis as Record<string, unknown>;
	globals.document = {
		body: { dataset: {} as Record<string, string> },
		documentElement: { dataset: {} as Record<string, string> },
		getElementById: (id: string) => elements[id] ?? null,
		querySelectorAll: () => [],
	};
	globals.window = { addEventListener: (name: string, listener: Listener) => (windowListeners[name] ??= []).push(listener) };
	globals.fetch = (url: string, init: RequestInit) => {
		fetched.push({ url, init });
		return answer();
	};
	return { elements, windowListeners, fetched, body: (globals.document as { body: { dataset: Record<string, string> } }).body };
}

let fresh = 0;
/** load imports session.ts anew: its ended state is the module's. */
async function load(): Promise<typeof import("./session.ts")> {
	return import(`./session.ts?fresh=${++fresh}`);
}

test("endedBy: 401, 403 or a redirect not followed end the session; anything else does not", () => {
	assert.equal(endedBy(401, "basic"), true);
	assert.equal(endedBy(403, "basic"), true);
	assert.equal(endedBy(0, "opaqueredirect"), true);
	for (const status of [200, 304, 404, 500, 502, 503]) assert.equal(endedBy(status, "basic"), false, String(status));
});

test("session: the probe refused ends the page once; the server away or answering leaves it", async () => {
	let answer = { status: 200, type: "basic" };
	let away = false;
	const stand = page(() => (away ? Promise.reject(new TypeError("failed to fetch")) : Promise.resolve(answer)));
	const session = await load();
	session.setSignIn(true);
	let stops = 0;
	const it = session.initSession(() => stops++);

	await it.check();
	away = true;
	await it.check();
	assert.equal(stops, 0);
	assert.equal(session.sessionEnded(), false);
	assert.equal(stand.elements["session-ended"].hidden, true);
	assert.equal(stand.fetched[0].url, "/daemon.json");
	assert.equal(stand.fetched[0].init.redirect, "manual");

	away = false;
	answer = { status: 401, type: "basic" };
	await it.check();
	await it.check();
	assert.equal(stops, 1);
	assert.equal(session.sessionEnded(), true);
	assert.equal(stand.elements["session-ended"].hidden, false);
	assert.equal(stand.body.dataset.session, "ended");
	assert.equal(stand.elements["status-dot"].title, "Session ended");
	assert.equal(stand.elements["daemon-bar"].hidden, true);
	assert.equal(stand.fetched.length, 3, "no probe once ended");
});

test("session: the page wires no Sign out and never posts /logout", async () => {
	const stand = page(() => Promise.resolve({ status: 200, type: "basic" }));
	const session = await load();
	session.setSignIn(true);
	const looked: string[] = [];
	const lookup = (globalThis as { document: { getElementById: (id: string) => unknown } }).document;
	const before = lookup.getElementById;
	lookup.getElementById = (id: string) => (looked.push(id), before(id));
	const it = session.initSession(() => {});
	await it.check();
	assert.equal(looked.includes("sign-out"), false);
	assert.equal(stand.fetched.some((one) => one.url === "/logout"), false);
});

test("session: daemon.js's refusal ends the page, told or found flagged", async () => {
	const stand = page(() => Promise.resolve({ status: 200, type: "basic" }));
	let session = await load();
	session.setSignIn(true);
	let stops = 0;
	session.initSession(() => stops++);
	for (const listener of stand.windowListeners[session.EndedEvent]) listener();
	assert.equal(stops, 1);

	const flagged = page(() => Promise.resolve({ status: 200, type: "basic" }));
	((globalThis as Record<string, unknown>).document as { documentElement: { dataset: Record<string, string> } }).documentElement.dataset.sessionRefused = "true";
	session = await load();
	session.setSignIn(true);
	session.initSession(() => stops++);
	assert.equal(stops, 2);
	assert.equal(flagged.elements["session-ended"].hidden, false);
});

test("session, sign-in off (the default): nothing ends the page, no probe", async () => {
	const stand = page(() => Promise.resolve({ status: 401, type: "basic" }));
	// daemon.js's flag set: with sign-in off it ends nothing
	((globalThis as Record<string, unknown>).document as { documentElement: { dataset: Record<string, string> } }).documentElement.dataset.sessionRefused = "true";
	const session = await load();
	assert.equal(session.signInOn(), false);
	let stops = 0;
	const it = session.initSession(() => stops++);
	await it.check();
	for (const listener of stand.windowListeners[session.EndedEvent]) listener();
	it.end();
	assert.equal(stops, 0);
	assert.equal(session.sessionEnded(), false);
	assert.equal(stand.elements["session-ended"].hidden, true);
	assert.equal(stand.fetched.length, 0, "no probe with sign-in off");
});

test("askSignIn: off or on as the server says, a 401 ends the page", async () => {
	for (const [answer, on, ended] of [
		[{ status: 200, type: "basic", json: async () => ({ on: false }) }, false, false],
		[{ status: 200, type: "basic", json: async () => ({ on: true }) }, true, false],
		[{ status: 401, type: "basic" }, true, true],
	] as const) {
		const stand = page(() => Promise.resolve({ ok: answer.status === 200, ...answer }));
		const session = await load();
		let stops = 0;
		const it = session.initSession(() => stops++);
		await session.askSignIn(it);
		assert.equal(stand.fetched[0].url, "/sign-in");
		assert.equal(session.signInOn(), on);
		assert.equal(session.sessionEnded(), ended);
		assert.equal(stops, ended ? 1 : 0);
	}
});
