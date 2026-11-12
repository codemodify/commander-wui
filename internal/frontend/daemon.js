// daemon.js: what the page says of commanderd while it is not reached.
// The web server starts commanderd when it is not running (goframework
// R115) and tells, at GET /daemon.json, that it is starting it, or why it
// could not; this shows it in the bar under the header (#daemon-bar) and
// in the status dot's title, until the page is connected. Plain JavaScript,
// copied as it is by build.sh: it needs no bundling.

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

async function poll() {
	if (dot?.dataset.state !== "connected") {
		try {
			const response = await fetch("/daemon.json", { cache: "no-store" });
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
