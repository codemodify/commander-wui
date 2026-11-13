// daemon.js: what the page says of commanderd while it is not reached.
// The web server starts commanderd when it is not running (goframework
// R115) and tells, at GET /daemon.json, that it is starting it, or why it
// could not; this shows it in the bar under the header (#daemon-bar) and
// in the status dot's title, until the page is connected. Plain JavaScript,
// copied as it is by build.sh: it needs no bundling. A poll refused (401,
// 403: the page's session has ended) tells the page (features/session.ts)
// and stops; so does a page whose session ended otherwise.

const bar = document.getElementById("daemon-bar");
const dot = document.getElementById("status-dot");

function show(note) {
	if (!bar) return;
	if (!note || !note.note || dot?.dataset.state === "connected") {
		bar.hidden = true;
		return;
	}
	bar.textContent = note.note;
	bar.dataset.problem = String(Boolean(note.problem));
	bar.hidden = false;
	if (dot) dot.title = note.note;
}

const ended = () => document.body.dataset.session === "ended";

async function poll() {
	if (ended()) return;
	if (dot?.dataset.state !== "connected") {
		try {
			const response = await fetch("/daemon.json", { cache: "no-store", redirect: "manual" });
			if (response.status === 401 || response.status === 403 || response.type === "opaqueredirect") {
				// the flag for a page not listening yet, the event for one listening
				document.documentElement.dataset.sessionRefused = "true";
				window.dispatchEvent(new Event("commander:session-ended"));
				return;
			}
			if (response.ok) show(await response.json());
		} catch {
			// the server itself is away: the status dot says so
		}
	} else {
		show(null);
	}
	setTimeout(poll, 2000);
}

poll();
