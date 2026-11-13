// Tests of the features' pure logic: node --test web/src/features/*.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Field, Job, Question, SourceDescription } from "../commanderapi.ts";
import {
	argvSetting, formatCommandLine, parseArgvSetting, parseChoices, parseCommandLine, shellQuote,
} from "./argv.ts";
import { baseName, conflictText, duration, humanSize, percent, rate, shortTime } from "./format.ts";
import { describe as describeJob, failureText, kindLabel, phaseLabel, queued, shown, verb, waiting } from "./jobsmodel.ts";
import { askAnswer, autoName, conflictAnswer, folderConflict, next, view } from "./questions.ts";
import { hostConnection, nameOf, newID, problem, remoteSources, save, saved, valuesOf } from "./connectionform.ts";
import { customGroups, extensions, globs, groupLabel, splitPatterns, validGroupName } from "./filetypes.ts";
import { filesURL, kindOf, looksBinary, readLimit } from "./viewerkind.ts";

test("humanSize, rate, duration, percent", () => {
	assert.equal(humanSize(0), "0 B");
	assert.equal(humanSize(1023), "1023 B");
	assert.equal(humanSize(1536), "1.5 KB");
	assert.equal(humanSize(3 * 1024 ** 3), "3.0 GB");
	assert.equal(rate(0), "");
	assert.equal(rate(2 * 1024 * 1024), "2.0 MB/s");
	assert.equal(duration(0), "");
	assert.equal(duration(45), "45s");
	assert.equal(duration(185), "3m 05s");
	assert.equal(duration(3720), "1h 02m");
	assert.equal(percent(1, 0), 0);
	assert.equal(percent(1, 3), 33);
	assert.equal(percent(5, 3), 100);
});

test("shortTime and baseName", () => {
	assert.equal(shortTime(undefined), "—");
	assert.equal(shortTime("0001-01-01T00:00:00Z"), "—");
	assert.equal(shortTime("nonsense"), "—");
	const local = new Date(2024, 2, 5, 7, 9);
	assert.equal(shortTime(local.toISOString()), "2024-03-05 07:09");
	assert.equal(baseName("/a/b/c.txt"), "c.txt");
	assert.equal(baseName("c.txt"), "c.txt");
	assert.equal(baseName("/a/b/"), "b");
});

test("conflictText lays out both entries", () => {
	const text = conflictText({
		path: "docs/readme.md",
		from: { name: "readme.md", kind: "file", size: 2048 },
		existing: { name: "readme.md", kind: "file", size: 10 },
	});
	assert.match(text, /^"readme.md" already exists\./);
	assert.match(text, /Existing\s+Incoming/);
	assert.match(text, /Size:\s+10 B\s+2.0 KB/);
	assert.match(text, /Modified:\s+—\s+—/);
});

test("parseCommandLine splits as a shell does", () => {
	assert.deepEqual(parseCommandLine("meld {path} {path2}"), ["meld", "{path}", "{path2}"]);
	assert.deepEqual(parseCommandLine(`  code  --goto   "{path}" `), ["code", "--goto", "{path}"]);
	assert.deepEqual(parseCommandLine(`a 'b c' "d \\"e\\"" f\\ g ''`), ["a", "b c", 'd "e"', "f g", ""]);
	assert.deepEqual(parseCommandLine(""), []);
	assert.throws(() => parseCommandLine(`a "b`), /unclosed/);
});

test("formatCommandLine reads back", () => {
	const argv = ["alacritty", "--working-directory", "{folder}", "-e", "sh", "-c", "it's here", ""];
	const line = formatCommandLine(argv);
	assert.equal(line, `alacritty --working-directory {folder} -e sh -c 'it'\\''s here' ''`);
	assert.deepEqual(parseCommandLine(line), argv);
});

test("launch settings", () => {
	assert.equal(argvSetting("meld {path} {path2}"), `["meld","{path}","{path2}"]`);
	assert.equal(argvSetting("   "), "");
	assert.deepEqual(parseArgvSetting(`["code","{path}"]`), ["code", "{path}"]);
	assert.equal(parseArgvSetting(""), null);
	assert.equal(parseArgvSetting("code"), null);
	assert.equal(parseArgvSetting(`[1]`), null);
	assert.deepEqual(parseChoices(undefined, ["a"]), ["a"]);
	assert.deepEqual(parseChoices(`["x", "", 3, "y"]`, ["a"]), ["x", "y"]);
	assert.deepEqual(parseChoices(`garbage`, ["a"]), ["a"]);
	assert.equal(shellQuote("/a/b.txt"), "/a/b.txt");
	assert.equal(shellQuote("/a b/it's"), `'/a b/it'\\''s'`);
});

const job = (fields: Partial<Job>): Job => ({ id: "j", kind: "copy", phase: "running", ...fields });

test("jobs: labels, the queue, waiting", () => {
	assert.equal(verb("copy"), "Copying…");
	assert.equal(verb("weird"), "Working…");
	assert.equal(kindLabel(job({ kind: "mirror", pairing: "p" })), "sync");
	assert.equal(kindLabel(job({ kind: "move" })), "move");
	assert.equal(phaseLabel(job({ phase: "asking" })), "prompt");
	assert.equal(phaseLabel(job({ phase: "paused", resumable: true })), "interrupted");
	const jobs = [job({ id: "a", phase: "done" }), job({ id: "b", phase: "queued" }), job({ id: "c", phase: "failed" }), job({ id: "d", phase: "cancelled" })];
	assert.deepEqual(queued(jobs).map((found) => found.id), ["b", "c"]);
	assert.equal(waiting(jobs), 1);
	const display = (place: Job["target"]) => place?.path ?? "";
	assert.deepEqual(describeJob(job({ sources: [{ path: "/a/x" }, { path: "/a/y" }], target: { path: "/b" } }), display), { what: "x, y", where: "/b" });
	assert.deepEqual(describeJob(job({ kind: "delete", sources: [{ path: "/a/x" }], target: { path: "" } }), display), { what: "x", where: "" });
	assert.deepEqual(describeJob(job({ kind: "download", url: "https://e/x", target: { path: "/d" } }), display), { what: "https://e/x", where: "/d" });
});

test("jobs: progress shown", () => {
	const view = shown(job({}), {
		id: "j", filesDone: 3, filesTotal: 10, bytesDone: 1024 * 1024, bytesTotal: 4 * 1024 * 1024, rate: 2 * 1024 * 1024, left: 2,
		current: [{ path: "a/b.bin", done: 50, size: 200 }],
	});
	assert.equal(view.file, "a/b.bin");
	assert.equal(view.current, 25);
	assert.equal(view.total, 25);
	assert.equal(view.meta, "1.0 MB / 4.0 MB · 3 / 10 files · 2.0 MB/s · 2s left");
	const paused = shown(job({ phase: "paused", failures: ["x: denied"], error: "boom" }), undefined);
	assert.equal(paused.meta, "paused");
	assert.equal(paused.messages, "x: denied\nboom");
	const counting = shown(job({ phase: "planning" }), { id: "j", filesDone: 0, filesTotal: 4, bytesDone: 0, bytesTotal: 0, rate: 0 });
	assert.equal(counting.total, 0);
	assert.equal(failureText(job({ phase: "done" })), null);
	assert.match(failureText(job({ phase: "failed", error: "no space" })) ?? "", /copy failed: no space/);
	assert.match(failureText(job({ phase: "done", failures: ["a: x"] })) ?? "", /1 failed/);
});

const question = (fields: Partial<Question>): Question => ({ id: "q", kind: "text", asked: "2024-01-01T00:00:00Z", ...fields });

test("questions: one at a time, oldest first", () => {
	const a = question({ id: "a", asked: "2024-01-02T00:00:00Z" });
	const b = question({ id: "b", asked: "2024-01-01T00:00:00Z" });
	assert.equal(next([], null), null);
	assert.equal(next([a, b], null)?.id, "b");
	assert.equal(next([a, b], "a")?.id, "a");
	assert.equal(next([a], "b")?.id, "a");
});

test("questions: views", () => {
	const conflict = view(question({
		kind: "conflict", conflict: { path: "x/y.txt", from: { name: "y.txt", kind: "file" }, existing: { name: "y.txt", kind: "file" } },
		message: `"/" is not a name`,
	}));
	assert.equal(conflict.dialog, "conflict");
	assert.equal(conflict.initial, "y.txt");
	assert.match(conflict.body, /already exists[\s\S]*is not a name/);
	const secret = view(question({ kind: "secret", message: "Password for web1" }));
	assert.equal(secret.field, "secret");
	assert.equal(secret.title, "Password");
	const confirm = view(question({ kind: "confirm", title: "Trust host?", link: "https://x", code: "AB-CD" }));
	assert.deepEqual([confirm.field, confirm.ok, confirm.cancel, confirm.link, confirm.code], ["none", "Yes", "No", "https://x", "AB-CD"]);
});

test("questions: answers", () => {
	assert.deepEqual(conflictAnswer("q", "skip-all"), { question: "q", choice: "skip-all" });
	assert.equal(conflictAnswer("q", "rename", "  "), null);
	assert.deepEqual(conflictAnswer("q", "rename", " new.txt "), { question: "q", choice: "rename", text: "new.txt" });
	assert.deepEqual(askAnswer(question({ kind: "text" }), true, " hi "), { question: "q", choice: "ok", text: "hi" });
	assert.deepEqual(askAnswer(question({ kind: "secret" }), true, " pw "), { question: "q", choice: "ok", text: " pw " });
	assert.deepEqual(askAnswer(question({ kind: "confirm" }), true), { question: "q", choice: "ok" });
	assert.deepEqual(askAnswer(question({ kind: "secret" }), false, "x"), { question: "q", choice: "cancel" });
});

const form: Field[] = [
	{ key: "location", label: "Location", kind: "text", required: true },
	{ key: "password", label: "Password", kind: "secret" },
	{ key: "region", label: "Region", kind: "text" },
	{ key: "parallel", label: "Parts at once", kind: "number" },
	{ key: "anonymous", label: "Anonymous", kind: "boolean" },
];
const source: SourceDescription = { name: "commander-plugin-fs-s3", kind: "remote", title: "S3", form };

test("connection form: values, problems, save", () => {
	const empty = valuesOf(form, null);
	assert.deepEqual(empty, { name: "", location: "", password: "", region: "", parallel: "", anonymous: "" });
	assert.equal(problem(form, empty), "Location is needed");
	assert.equal(problem(form, { ...empty, location: "s3://b", parallel: "x" }), "Parts at once is a number");
	const made = save("id1", source, { name: "", location: " s3://bucket/f ", password: "pw", region: "", parallel: "4", anonymous: "true" });
	assert.deepEqual(made, {
		connection: { id: "id1", source: "commander-plugin-fs-s3", name: "bucket/f", location: "s3://bucket/f", options: { parallel: 4, anonymous: true } },
		secrets: { password: "pw" },
	});
	const kept = save("id1", source, { name: "Mine", location: "s3://b", password: "", region: "eu", parallel: "", anonymous: "false" });
	assert.deepEqual(kept, { connection: { id: "id1", source: "commander-plugin-fs-s3", name: "Mine", location: "s3://b", options: { region: "eu" } }, secrets: null });
	const back = valuesOf(form, { ...kept.connection, secrets: ["password"] });
	assert.deepEqual(back, { name: "Mine", location: "s3://b", password: "", region: "eu", parallel: "", anonymous: "" });
});

test("connections: hosts, names, ids, sources", () => {
	assert.equal(nameOf("sftp://deploy@web1:22/srv/"), "web1/srv");
	assert.equal(nameOf("odd"), "odd");
	const host = hostConnection("x", { alias: "web1" });
	assert.deepEqual(host, { id: "x", source: "commander-plugin-fs-sftp", name: "web1", location: "sftp://web1/" });
	assert.equal(saved([host], "commander-plugin-fs-sftp", "sftp://web1")?.id, "x");
	assert.equal(saved([host], "commander-plugin-fs-s3", "sftp://web1/"), undefined);
	assert.match(newID(), /^[0-9a-f]{16}$/);
	const sources = remoteSources([source, { name: "disk", kind: "disk", title: "Disk" }, { name: "b", kind: "remote", title: "FTP" }]);
	assert.deepEqual(sources.map((found) => found.title), ["FTP", "S3"]);
});

test("file types", () => {
	const settings = { "settings/file_types_video": "MP4, .mkv,", "settings/file_types_custom_groups": "fonts, ,research", "settings/file_types_custom_fonts": "ttf,otf" };
	assert.deepEqual(extensions(settings, "video"), ["mp4", "mkv"]);
	assert.deepEqual(globs(settings, "video"), ["*.mp4", "*.mkv"]);
	assert.deepEqual(globs(settings, "fonts"), ["*.ttf", "*.otf"]);
	assert.ok(globs({}, "coding_folders").includes("node_modules"));
	assert.deepEqual(customGroups(settings), ["fonts", "research"]);
	assert.equal(validGroupName("fonts"), true);
	assert.equal(validGroupName("video"), false);
	assert.equal(validGroupName("Bad Name"), false);
	assert.equal(groupLabel("disk_images"), "Disk images");
	assert.equal(groupLabel("fonts"), "Fonts");
	assert.deepEqual(splitPatterns(" *.iso, ,build "), ["*.iso", "build"]);
});

test("viewer: kinds, limits, binary, URLs", () => {
	assert.equal(kindOf("a.PNG"), "image");
	assert.equal(kindOf("doc.pdf"), "pdf");
	assert.equal(kindOf("readme.md"), "markdown");
	assert.equal(kindOf("Makefile"), "text");
	assert.equal(kindOf("a.md.txt"), "text");
	assert.equal(readLimit({ path: "/a" }), 4 << 20);
	assert.equal(readLimit({ connection: "c", path: "a" }), 1 << 20);
	assert.equal(readLimit({ archive: "/a.zip", path: "a" }), 1 << 20);
	assert.equal(readLimit({ archive: "b.zip", outer: ["/a.zip"], path: "a" }), 1 << 20);
	assert.equal(looksBinary(new TextEncoder().encode("hello")), false);
	assert.equal(looksBinary(new Uint8Array([104, 0, 105])), true);
	assert.equal(filesURL({ path: "/a b" }), "/files?place=" + encodeURIComponent(`{"path":"/a b"}`));
	assert.ok(filesURL({ path: "/a" }, true).endsWith("&download=1"));
	const nested = { path: "x", archive: "in/b.zip", outer: ["/a.zip"] };
	assert.deepEqual(JSON.parse(new URLSearchParams(filesURL(nested).split("?")[1]).get("place")!), nested);
});

test("conflicts: rename auto, a folder's merge and new folder, as the daemon takes them", () => {
	assert.deepEqual(conflictAnswer("q", "rename-auto"), { question: "q", choice: "rename-auto" });
	assert.deepEqual(conflictAnswer("q", "merge-all"), { question: "q", choice: "merge-all" });
	assert.deepEqual(conflictAnswer("q", "new-folder"), { question: "q", choice: "new-folder" });
	const conflict = (from: string, existing: string) => ({ id: "q", kind: "conflict", asked: "", conflict: { path: "x", from: { name: "x", kind: from }, existing: { name: "x", kind: existing } } });
	assert.equal(folderConflict(conflict("folder", "folder")), true);
	assert.equal(folderConflict(conflict("file", "file")), false);
	assert.equal(folderConflict(conflict("folder", "file")), false);
});

test("autoName: the daemon's rule", () => {
	assert.equal(autoName("report.txt", false, 1), "report-01.txt");
	assert.equal(autoName("a.tar.gz", false, 1), "a-01.tar.gz");
	assert.equal(autoName("A.TAR.ZST", false, 2), "A-02.TAR.ZST");
	assert.equal(autoName(".bashrc", false, 1), ".bashrc-01");
	assert.equal(autoName(".config.json", false, 1), ".config-01.json");
	assert.equal(autoName("README", false, 3), "README-03");
	assert.equal(autoName("photos.2024", true, 1), "photos.2024-01");
	assert.equal(autoName("report.txt", false, 100), "report-100.txt");
});
