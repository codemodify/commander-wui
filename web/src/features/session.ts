// The page's session (goframework's httpserver.Launch, behind every path):
// Sign out (the header's #sign-out) and the notice when the session has
// ended (#session-ended): signed out here or in another tab, the server
// restarted (the cookie unknown to it), or the session expired. The page
// then stops: no reconnecting, no polling, no "connecting…" left showing;
// a new session is opened from a terminal, with `commander-wui open`.
// Sign-in is off by default (GET /sign-in says, askSignIn): no session, so
// no Sign out, and nothing ends the page.

/** EndedEvent is what daemon.js dispatches on window when its poll is refused (401/403), after setting html's data-session-refused for a page not listening yet. */
export const EndedEvent = "commander:session-ended";

/** endedBy tells, from the probe's answer, whether the session has ended: 401 or 403, or a redirect (to a sign-in page) the probe did not follow. */
export function endedBy(status: number, type: ResponseType | string): boolean {
	return status === 401 || status === 403 || type === "opaqueredirect";
}

let over = false;
let signIn = false;

/** signInOn tells whether sign-in is on (GET /sign-in said so): off, the page has no session to end. */
export function signInOn(): boolean {
	return signIn;
}

/** setSignIn records whether sign-in is on, and shows Sign out only then. */
export function setSignIn(on: boolean): void {
	signIn = on;
	const button = document.getElementById("sign-out");
	if (button) button.hidden = !on;
}

/** sessionEnded tells whether the page's session has ended: the page's loops stop polling then. */
export function sessionEnded(): boolean {
	return over;
}

/** Session is the page's session: check probes it, end shows it ended. */
export interface Session {
	/** check probes the session (after the WebSocket closed or a dial failed): ended, it ends the page; the server merely away, it leaves the reconnecting as it is. */
	check(): Promise<void>;
	/** end ends the page's session here: the notice, every reconnect and poll stopped. */
	end(): void;
}

/** initSession wires Sign out and the ended notice; stop is told once, when the session ends, to stop the connection's reconnecting. */
export function initSession(stop: () => void): Session {
	const end = () => {
		if (over || !signIn) return;
		over = true;
		try {
			stop();
		} catch (error) {
			console.debug("stopping the connection:", error);
		}
		for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
		// body[data-session="ended"] leaves only the notice showing (index.html's CSS)
		document.body.dataset.session = "ended";
		const status = document.getElementById("status-dot");
		if (status) {
			status.dataset.state = "disconnected";
			status.title = "Session ended";
		}
		const bar = document.getElementById("daemon-bar");
		if (bar) bar.hidden = true;
		const notice = document.getElementById("session-ended");
		if (notice) notice.hidden = false;
	};
	let checking: Promise<void> | null = null;
	const check = () => {
		if (over || !signIn) return Promise.resolve();
		checking ??= (async () => {
			try {
				const response = await fetch("/daemon.json", { cache: "no-store", redirect: "manual", credentials: "same-origin" });
				if (endedBy(response.status, response.type)) end();
			} catch {
				// the server is away: the connection keeps trying
			} finally {
				checking = null;
			}
		})();
		return checking;
	};
	window.addEventListener(EndedEvent, end);
	if (document.documentElement.dataset.sessionRefused === "true") end();
	document.getElementById("sign-out")?.addEventListener("click", () => {
		// the session is over whatever the answer: the notice at once
		void fetch("/logout", { method: "POST", cache: "no-store", redirect: "manual", credentials: "same-origin" }).catch(() => {});
		end();
	});
	return { check, end };
}

/** askSignIn asks the server whether sign-in is on (GET /sign-in) and sets it; a 401 is a session already over, which it ends. */
export async function askSignIn(session: Session): Promise<void> {
	try {
		const response = await fetch("/sign-in", { cache: "no-store", redirect: "manual", credentials: "same-origin" });
		if (response.status === 401 || response.type === "opaqueredirect") {
			setSignIn(true);
			session.end();
			return;
		}
		if (!response.ok) return;
		setSignIn(((await response.json()) as { on: boolean }).on === true);
	} catch {
		// the server is away: Sign out stays hidden
	}
}
