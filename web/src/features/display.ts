// A place as a person reads it, from what the workspace tells of it: the
// display of a tab showing it (or its folder), else its connection's name
// and its path.

import type { Place } from "../commanderapi.ts";
import type { State } from "../workspace.ts";
import { base, parent, same } from "../places.ts";

/** displayOf writes a place for a person. */
export function displayOf(state: State | null, place: Place | undefined): string {
	if (!place) return "";
	const tabs = state?.tabs ?? [];
	const showing = tabs.find((tab) => tab.kind === "folder" && tab.display && same(tab.place, place));
	if (showing?.display) return showing.display;
	const folder = parent(place);
	const holding = folder ? tabs.find((tab) => tab.kind === "folder" && tab.display && same(tab.place, folder)) : undefined;
	if (holding?.display) return holding.display.replace(/\/+$/, "") + "/" + base(place);
	let path = place.archive ? `${place.archive}/${place.path}`.replace(/\/+$/, "") : place.path;
	if (place.connection) {
		const connection = state?.connections.find((found) => found.id === place.connection);
		const root = connection ? connection.location.replace(/\/+$/, "") : place.connection;
		path = `${root}/${path.replace(/^\/+/, "")}`;
	}
	return path || "/";
}
