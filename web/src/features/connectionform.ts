// A connection's editor is built from its source's form (SourceDescription
// .form): the field "location" is the connection's Location, the others its
// Options, except those of kind "secret", which go to SaveConnection's
// secrets and never into the options. No DOM here.

import type { Connection, Field, Host, SaveConnection, SourceDescription } from "../commanderapi.ts";

/** SFTPSource is the SFTP plugin's name, which SSH hosts are saved as. */
export const SFTPSource = "commander-plugin-fs-sftp";

/** Values are a form's fields as typed, by key; "name" is the connection's name. */
export type Values = Record<string, string>;

/** valuesOf fills a form from a connection: its name, location and options; secrets stay empty (the daemon never
 * sends them). */
export function valuesOf(fields: readonly Field[], connection: Connection | null): Values {
	const values: Values = { name: connection?.name ?? "" };
	const options = (connection?.options && typeof connection.options === "object" ? connection.options : {}) as Record<string, unknown>;
	for (const field of fields) {
		if (field.key === "location") {
			values[field.key] = connection?.location ?? "";
		} else if (field.kind === "secret") {
			values[field.key] = "";
		} else if (connection && field.key in options) {
			const value = options[field.key];
			values[field.key] = value === null || value === undefined ? "" : String(value);
		} else {
			values[field.key] = connection ? "" : field.kind === "boolean" ? field.default ?? "" : "";
		}
	}
	return values;
}

/** problem tells what keeps a form from being saved, or null. */
export function problem(fields: readonly Field[], values: Values): string | null {
	for (const field of fields) {
		if (!field.required || field.kind === "secret") continue;
		if (!(values[field.key] ?? "").trim()) return `${field.label} is needed`;
	}
	for (const field of fields) {
		const value = (values[field.key] ?? "").trim();
		if (field.kind === "number" && value !== "" && !Number.isFinite(Number(value))) return `${field.label} is a number`;
	}
	return null;
}

/** save makes the SaveConnection of a form: options from the fields not secret (empty ones left out, numbers as
 * numbers, booleans as booleans), secrets from the secret ones typed in (an empty one keeps the one saved), null
 * secrets when none was typed. */
export function save(id: string, source: SourceDescription, values: Values): SaveConnection {
	const options: Record<string, unknown> = {};
	const secrets: Record<string, string> = {};
	let location = "";
	for (const field of source.form ?? []) {
		const raw = values[field.key] ?? "";
		if (field.key === "location") {
			location = raw.trim();
			continue;
		}
		if (field.kind === "secret") {
			if (raw !== "") secrets[field.key] = raw;
			continue;
		}
		const value = raw.trim();
		if (field.kind === "boolean") {
			if (value === "true") options[field.key] = true;
		} else if (field.kind === "number") {
			if (value !== "") options[field.key] = Number(value);
		} else if (value !== "") {
			options[field.key] = value;
		}
	}
	const name = (values.name ?? "").trim() || nameOf(location) || source.title;
	const connection: Connection = { id, source: source.name, name, location };
	if (Object.keys(options).length > 0) connection.options = options;
	return { connection, secrets: Object.keys(secrets).length > 0 ? secrets : null };
}

/** nameOf names a connection after its location's host and folder: "sftp://deploy@web1/srv" is "web1/srv". */
export function nameOf(location: string): string {
	const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?]*)(?::\d+)?(\/[^?]*)?/i.exec(location);
	if (!match) return location;
	const folder = (match[2] ?? "").replace(/\/+$/, "");
	return (match[1] ?? "") + folder;
}

/** hostLocation is where an SSH host's files are: "sftp://<alias>/". */
export function hostLocation(host: Host): string {
	return `sftp://${host.alias}/`;
}

/** hostConnection is an SSH host saved as an SFTP connection. */
export function hostConnection(id: string, host: Host): Connection {
	return { id, source: SFTPSource, name: host.alias, location: hostLocation(host) };
}

/** saved finds the connection saved with a source and location, ignoring a trailing slash. */
export function saved(connections: readonly Connection[], source: string, location: string): Connection | undefined {
	const trim = (text: string) => text.replace(/\/+$/, "");
	return connections.find((found) => found.source === source && trim(found.location) === trim(location));
}

/** newID makes a connection's or pairing's ID, as the daemon's are: 16 hex digits. */
export function newID(): string {
	const bytes = new Uint8Array(8);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** remoteSources lists the sources connections are made to, by title. */
export function remoteSources(sources: readonly SourceDescription[]): SourceDescription[] {
	return sources.filter((source) => source.kind === "remote").sort((a, b) => a.title.localeCompare(b.title));
}
